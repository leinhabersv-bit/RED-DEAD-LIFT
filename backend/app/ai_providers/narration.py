"""Mandy delivery settings for supported ElevenLabs models."""


def narration_payload(text: str, model_id: str) -> dict[str, object]:
    payload: dict[str, object] = {"text": text, "model_id": model_id}
    if model_id in {"eleven_multilingual_v2", "eleven_flash_v2_5", "eleven_turbo_v2_5"}:
        payload["voice_settings"] = {
            "stability": 0.56,
            "similarity_boost": 0.76,
            "style": 0.0,
            "speed": 0.95,
            "use_speaker_boost": True,
        }
    return payload
