import json
from uuid import uuid4

import httpx
import pytest
from pydantic import ValidationError

from app.personalization.consent import AssessmentConsent
from app.personalization.supabase_repository import SupabaseUserIntelligenceRepository


@pytest.mark.parametrize("status", ["granted", "withdrawn"])
def test_consent_uses_owner_client_only(status):
    owner = uuid4()
    body = dict(status=status, scope="assessment", policy_version="assessment-v1", data_mode="synthetic",
                request_id=str(uuid4()), expected_consent_revision=0)
    choice = AssessmentConsent(**body)
    calls = []

    def respond(request):
        calls.append(request)
        return httpx.Response(204)

    with httpx.Client(base_url="https://test.invalid", transport=httpx.MockTransport(respond)) as client:
        repo = SupabaseUserIntelligenceRepository(client, owner)
        with pytest.raises(PermissionError):
            repo.record_assessment_consent(uuid4(), choice)
        repo.record_assessment_consent(owner, choice)
    request, = calls
    assert request.url.path == "/rest/v1/rpc/safemove_record_assessment_consent"
    assert json.loads(request.content) == body
    for invalid in (dict(user_id=owner), dict(scope="camera"), dict(status="unknown"), dict(policy_version=" "),
                    dict(expected_consent_revision=-1), dict(expected_consent_revision=True), dict(request_id=owner.int)):
        with pytest.raises(ValidationError):
            AssessmentConsent(**(body | invalid))
