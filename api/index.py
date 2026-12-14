"""Expose the public app and, when configured, the owner-scoped account API."""

from fastapi import HTTPException, Response

from backend.app.main import create_app
from backend.app.personalization.data_access import SupabaseAccess

try:
    supabase = SupabaseAccess.from_environment()
except ValueError:
    supabase = None

app = create_app(enable_personalization=supabase is not None, supabase=supabase)


@app.get("/api/account/status")
def account_status(response: Response):
    response.headers["Cache-Control"] = "no-store"
    return {"configured": supabase is not None}


if supabase is None:
    @app.api_route("/api/profile", methods=["GET", "POST", "PATCH"])
    @app.get("/api/integrations/status")
    @app.post("/api/safety/check")
    @app.post("/api/coach/session")
    @app.post("/api/assessment/complete")
    @app.post("/api/plan/generate")
    @app.post("/api/screening/generate")
    @app.post("/api/recommendations")
    @app.post("/api/coach/{operation}")
    @app.post("/api/voice/{operation}")
    @app.api_route("/api/progress", methods=["GET", "POST"])
    @app.api_route("/api/pain", methods=["GET", "POST"])
    @app.api_route("/api/injury-history", methods=["GET", "POST"])
    @app.patch("/api/injury-history/{id}")
    @app.get("/api/pain/trends")
    @app.get("/api/alerts")
    @app.post("/api/alerts/{id}/acknowledge")
    @app.get("/api/report/{id}/pdf")
    @app.get("/api/report/{id}")
    def account_service_unavailable():
        raise HTTPException(status_code=503, detail="The account service is not configured.")
