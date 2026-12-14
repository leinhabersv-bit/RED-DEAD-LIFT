"""Credential-free authentication tests using locally generated signing keys."""

from contextlib import contextmanager
import json
from time import time
from unittest.mock import Mock
from uuid import UUID

from cryptography.hazmat.primitives.asymmetric import ec, rsa
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
import httpx
import jwt
import pytest

from backend.app.authentication import (
    AuthenticationUnavailable, InvalidAccessToken, SupabaseTokenVerifier, require_user,
)
from backend.app.authorization import CurrentUser, forbidden, privileged_operation, require_owner, scoped_supabase
from backend.app.main import app as production_app
from backend.app.supabase_config import SupabaseSettings

ORIGIN = "https://abcdefghijklmnopqrst.supabase.co"
ISSUER = ORIGIN + "/auth/v1"
SUBJECT = UUID(int=1)
OTHER = UUID(int=2)
PUBLISHABLE = "sb_" + "publishable_" + "fixture_key_for_tests"
SECRET = "sb_" + "secret_" + "fixture_key_for_tests"
SETTINGS = SupabaseSettings.from_mapping({
    "SUPABASE_URL": ORIGIN, "SUPABASE_PUBLISHABLE_KEY": PUBLISHABLE, "SUPABASE_SECRET_KEY": SECRET,
})


def sign(key, kid="one", algorithm="ES256", **claims):
    now = int(time())
    return jwt.encode(
        {"iss": ISSUER, "sub": str(SUBJECT), "role": "authenticated", "aud": "authenticated",
         "iat": now - 1, "exp": now + 60, **claims},
        key, algorithm=algorithm, headers={"kid": kid},
    )


def published(key, kid="one", algorithm="ES256"):
    converter = jwt.algorithms.get_default_algorithms()[algorithm]
    return json.loads(converter.to_jwk(key.public_key())) | {"kid": kid, "alg": algorithm, "use": "sig"}


def offline(fn):
    return SupabaseTokenVerifier(SETTINGS, transport=httpx.MockTransport(fn))


@pytest.fixture(scope="module")
def signing_key():
    return ec.generate_private_key(ec.SECP256R1())


def local_verifier(key):
    return offline(lambda _: httpx.Response(200, json={"keys": [published(key)]}))


@pytest.mark.parametrize("algorithm", ["ES256", "RS256"])
def test_valid_signed_user(signing_key, algorithm):
    key = signing_key if algorithm == "ES256" else rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def jwks(request):
        assert str(request.url) == ISSUER + "/.well-known/jwks.json"
        assert "authorization" not in request.headers and "apikey" not in request.headers
        return httpx.Response(200, json={"keys": [published(key, algorithm=algorithm)]})

    token = sign(key, algorithm=algorithm)
    identity = offline(jwks).verify(token)
    assert identity.user_id == SUBJECT
    assert token not in repr(identity)


@pytest.mark.parametrize("claims", [
    {"iss": "https://wrong.invalid/auth/v1"}, {"aud": "anon"}, {"role": "service_role"},
    {"exp": 1}, {"iat": 4_000_000_000}, {"nbf": 4_000_000_000}, {"exp": True},
    {"sub": "not-a-uuid"}, {"sub": str(UUID(int=0))},
])
def test_invalid_claims(signing_key, claims):
    with pytest.raises(InvalidAccessToken):
        local_verifier(signing_key).verify(sign(signing_key, **claims))


def test_invalid_signature_and_unsupported_or_malformed_token(signing_key):
    verifier = local_verifier(signing_key)
    for token in (
        sign(ec.generate_private_key(ec.SECP256R1())), "bad", "mock-user", "X" * 8193,
        jwt.encode({"sub": str(SUBJECT)}, key="", algorithm="none"),
        jwt.encode({"sub": str(SUBJECT)}, key="synthetic " * 8, algorithm="HS384"),
    ):
        with pytest.raises(InvalidAccessToken):
            verifier.verify(token)


def test_rotation_refreshes_unknown_key_and_expiration_drops_retired_keys(signing_key, monkeypatch):
    base_clock = [1000.0]
    monkeypatch.setattr("backend.app.authentication.monotonic", lambda: base_clock[0])
    next_key = ec.generate_private_key(ec.SECP256R1())
    keys = [published(signing_key)]
    calls = []

    def jwks(request):
        calls.append(request)
        return httpx.Response(200, json={"keys": keys})

    verifier = offline(jwks)
    original = sign(signing_key)
    assert verifier.verify(original).user_id == SUBJECT
    keys.append(published(next_key, "next"))
    assert verifier.verify(sign(next_key, kid="next")).user_id == SUBJECT
    with pytest.raises(InvalidAccessToken):
        verifier.verify(sign(next_key, kid="unknown"))
    assert len(calls) == 2
    base_clock[0] += 301
    keys.pop(0)
    with pytest.raises(InvalidAccessToken):
        verifier.verify(original)
    assert len(calls) == 3


@pytest.mark.parametrize("error", [httpx.ReadTimeout, httpx.ConnectError, 503])
def test_provider_outage_fails_closed(signing_key, error):
    def respond(request):
        if isinstance(error, int):
            return httpx.Response(error)
        raise error("fixture transport failed", request=request)

    with pytest.raises(AuthenticationUnavailable):
        offline(respond).verify(sign(signing_key))


def test_legacy_uses_auth_and_rechecks_claims():
    key = "fixture-legacy-signing-material" * 2

    def user(request):
        assert request.url.path == "/auth/v1/user"
        assert request.headers["apikey"] == PUBLISHABLE
        assert SECRET not in repr(request.headers)
        token = request.headers["authorization"].split(" ")[1]
        try:
            jwt.decode(token, key, algorithms=["HS256"], options={"verify_aud": False})
        except jwt.InvalidTokenError:
            return httpx.Response(401, json={"message": "sensitive details"})
        return httpx.Response(200, json={"id": str(SUBJECT)})

    verifier = offline(user)
    assert verifier.verify(sign(key, algorithm="HS256")).user_id == SUBJECT
    for token in (
        sign(key, algorithm="HS256", sub=str(OTHER)),
        sign(key, algorithm="HS256", aud="wrong"),
        sign(key, algorithm="HS256", iss="https://wrong.invalid"),
        sign(key, algorithm="HS256", exp=1),
        sign("different-signing-material" * 2, algorithm="HS256"),
    ):
        with pytest.raises(InvalidAccessToken):
            verifier.verify(token)

    with pytest.raises(AuthenticationUnavailable):
        offline(lambda _: httpx.Response(503)).verify(sign(key, algorithm="HS256"))


def test_fastapi_dependency_status_and_ownership(monkeypatch, signing_key):
    verifier = local_verifier(signing_key)
    factory = Mock(return_value=verifier)
    monkeypatch.setattr("backend.app.authentication._verifier", factory)
    monkeypatch.setattr("backend.app.authentication.load_supabase_settings", lambda: SETTINGS)
    test_app = FastAPI()

    @test_app.get("/owned/{stored_owner}")
    def owned(stored_owner: UUID, user: CurrentUser):
        # Test seam only. Real owners are loaded from storage, never from the request.
        require_owner(user, stored_owner)
        return {"id": str(user.user_id)}

    @test_app.get("/forbidden", dependencies=[Depends(require_user)])
    def denied():
        raise forbidden()

    with TestClient(test_app) as client:
        path = f"/owned/{SUBJECT}"
        token = sign(signing_key)
        auth = {"Authorization": "Bearer " + token, "X-User-ID": str(OTHER)}
        response = client.get(path)
        assert response.status_code == 401 and response.headers["WWW-Authenticate"] == "Bearer"
        assert client.get(path, headers={"Authorization": "Basic fake"}).status_code == 401
        assert client.get(path, headers=[*auth.items(), ("Authorization", auth["Authorization"])]).status_code == 401
        assert client.get(path, headers=auth).json() == {"id": str(SUBJECT)}
        assert client.get(f"/owned/{OTHER}", headers=auth).status_code == 404
        assert client.get("/forbidden", headers=auth).status_code == 403

        factory.return_value = offline(lambda _: httpx.Response(503, text=token))
        response = client.get(path, headers=auth)
        assert response.status_code == 503
        assert token not in response.text
    factory.assert_called_with(ORIGIN, SETTINGS.publishable_key)
    assert set(production_app.openapi()["paths"]) == {"/", "/health", "/api/info", "/api/replay/review", "/api/replay/measure", "/api/replay/squat"}


def test_scoped_and_privileged_boundaries(monkeypatch, signing_key):
    token = sign(signing_key)
    user = local_verifier(signing_key).verify(token)
    ordinary = Mock()
    elevated = Mock()

    @contextmanager
    def user_factory(settings, access_token):
        ordinary(settings, access_token)
        yield "user"

    @contextmanager
    def privileged_factory(settings):
        elevated(settings)
        yield "privileged"

    monkeypatch.setattr("backend.app.authorization.load_supabase_settings", lambda: SETTINGS)
    monkeypatch.setattr("backend.app.authorization.user_client", user_factory)
    monkeypatch.setattr("backend.app.authorization.privileged_client", privileged_factory)
    session = scoped_supabase(user)
    try:
        assert next(session) == "user"
    finally:
        session.close()
    ordinary.assert_called_once_with(SETTINGS, token)
    with pytest.raises(HTTPException) as exc:
        with privileged_operation(user, authorize=lambda _: False):
            pytest.fail("Unauthorized privileged operation")
    assert exc.value.status_code == 403
    elevated.assert_not_called()
    with privileged_operation(user, authorize=lambda owner: owner == SUBJECT) as client:
        assert client == "privileged"
    elevated.assert_called_once_with(SETTINGS)
