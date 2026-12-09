
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(
    title="SafeMove API",
    description="Personalized movement intelligence platform",
    version="0.1.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173"
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"]
)


@app.get("/")
def root():
    return {
        "message": "Welcome to SafeMove",
        "status": "running",
        "version": "0.1.0"
    }


@app.get("/health")
def health():
    return {
        "status": "healthy",
        "service": "safemove-api"
    }


@app.get("/api/info")
def project_info():
    return {
        "name": "SafeMove",
        "tagline": "Predict. Prevent. Perform.",
        "movements": [
            "Squat",
            "Lunge",
            "Running",
            "Jump",
            "Deadlift"
        ],
        "integrations": {
            "adaption_ai": "pending",
            "elevenlabs": "pending",
            "supabase": "pending"
        }
    }


