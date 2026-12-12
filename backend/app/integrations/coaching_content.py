import unicodedata
from typing import Literal

from ..personalization.recommendation_schemas import FindingCode
from ..personalization.recommendations import FINDING_LANGUAGE, STOP_CONDITIONS, CoachingLanguage, Evaluation, PracticeMatch
from ..personalization.schemas import Movement
from ..personalization.screening_schemas import SafetyDecision
from .adaption.provider import Language


ChatIntent = Literal["observation", "recommendation", "cue", "safety", "unsupported"]

SPANISH_FINDINGS = {
    FindingCode.BILATERAL_ASYMMETRY: CoachingLanguage(
        "Los dos lados se movieron de forma distinta en la grabación.",
        "Presta atención a que ambos lados se muevan de manera uniforme.",
        "Mantén un ritmo lo más uniforme y cómodo posible.",
    ),
    FindingCode.MOVEMENT_INSTABILITY: CoachingLanguage(
        "Algunas partes del movimiento se vieron inestables en la grabación.",
        "Busca una posición estable antes de volver a moverte.",
        "Haz una pausa breve cuando estés en una posición estable.",
    ),
    FindingCode.LIMITED_RANGE_OF_MOTION: CoachingLanguage(
        "La grabación mostró un recorrido corto en la parte evaluada del movimiento.",
        "Usa un recorrido cómodo que puedas controlar.",
        "Mantén el movimiento corto y suave.",
    ),
    FindingCode.MOVEMENT_CONTROL_DEVIATION: CoachingLanguage(
        "Una parte de la grabación mostró un movimiento distinto del patrón esperado.",
        "Cambia de dirección o de ritmo de forma suave.",
        "Muévete despacio para mantener el control.",
    ),
    FindingCode.REPETITION_INCONSISTENCY: CoachingLanguage(
        "Las repeticiones variaron en la grabación.",
        "Busca un ritmo que puedas repetir dentro de un recorrido cómodo.",
        "Usa el mismo ritmo suave cada vez.",
    ),
    FindingCode.MOVEMENT_DETERIORATION: CoachingLanguage(
        "Las últimas repeticiones se vieron menos controladas que las primeras en la grabación.",
        "Intenta mantener el mismo control durante toda la práctica.",
        "Haz una pausa cuando te cueste más controlar el movimiento.",
    ),
}

# Exact source strings keep updated library instructions from using stale translations.
SPANISH_PRACTICE_TEXT = {
    "Stand near a stable counter and use it lightly for support.": "Ponte cerca de una encimera estable y apóyate suavemente.",
    "Bend your hips and knees a little, then stand tall again.": "Flexiona un poco las caderas y las rodillas y vuelve a erguirte.",
    "Keep the squat shallow and unloaded.": "Haz una sentadilla poco profunda y sin carga.",
    "Use a stable counter for support and place one foot ahead of the other.": "Apóyate en una encimera estable y coloca un pie delante del otro.",
    "Bend both knees a little, stand back up, then change stance when steady.": "Flexiona un poco ambas rodillas, vuelve a erguirte y cambia de posición cuando tengas estabilidad.",
    "Use four repetitions total, two with each foot forward. Keep both feet planted.": "Haz cuatro repeticiones en total, dos con cada pie delante. Mantén ambos pies apoyados.",
    "Walk on a level, clear surface at an easy pace.": "Camina a un ritmo suave sobre una superficie plana y despejada.",
    "Let each step land at a steady rhythm and end the walk if the rhythm becomes hard to maintain.": "Mantén un ritmo uniforme y termina la caminata si te cuesta mantenerlo.",
    "Keep the practice at walking pace on a level surface.": "Realiza la práctica a paso de caminata sobre una superficie plana.",
    "Stand with both feet on the floor and soften your hips and knees a little.": "Apoya ambos pies en el suelo y flexiona ligeramente las caderas y las rodillas.",
    "Pause in the position, then stand up smoothly before the next repetition.": "Haz una pausa en esa posición y vuelve a erguirte suavemente antes de la siguiente repetición.",
    "Keep both feet on the floor throughout and keep knee bend comfortable.": "Mantén ambos pies en el suelo y flexiona las rodillas hasta donde te resulte cómodo.",
    "Stand with feet comfortably apart and soften your knees.": "Separa los pies a una distancia cómoda y flexiona ligeramente las rodillas.",
    "Move your hips back a little, then return to standing at the same steady pace.": "Lleva un poco las caderas hacia atrás y vuelve a erguirte al mismo ritmo.",
    "Keep the hinge unloaded and within a comfortable range.": "Haz la flexión de cadera sin carga y dentro de un recorrido cómodo.",
    "Practice a steady lowering and standing rhythm.": "Practica un ritmo uniforme al bajar y al volver a erguirte.",
    "Practice a small, steady bend with one foot ahead of the other.": "Practica una flexión corta y estable con un pie delante del otro.",
    "Practice even step timing at an easy walking pace.": "Practica pasos uniformes a un ritmo de caminata suave.",
    "Practice a steady landing position with both feet on the floor.": "Practica una posición de aterrizaje estable con ambos pies en el suelo.",
    "Practice a steady hip hinge without external load.": "Practica una flexión de cadera estable y sin carga externa.",
}

SPANISH_SAFETY = {
    "Pause activity and run a new safety check.": "Detén la actividad y realiza una nueva comprobación de seguridad.",
    "Stop activity and contact your local emergency services now.": "Detén la actividad y contacta ahora con los servicios de emergencia de tu zona.",
    "Stop activity and seek urgent medical care now.": "Detén la actividad y busca atención médica urgente ahora.",
    "Follow any professional restrictions. Stop screening if symptoms appear or worsen.": (
        "Respeta las restricciones indicadas por profesionales. Detén la evaluación si aparecen o empeoran los síntomas."
    ),
    "Complete the missing information before repeating the safety check. Seek professional guidance if unsure.": (
        "Completa la información que falta antes de repetir la comprobación de seguridad. Si tienes dudas, consulta a un profesional."
    ),
    "Pause screening. Discuss your symptoms or restrictions with a qualified healthcare professional.": (
        "Detén la evaluación. Consulta tus síntomas o restricciones con un profesional de la salud cualificado."
    ),
}

SPANISH_MOVEMENTS = {
    Movement.SQUAT: "sentadilla",
    Movement.LUNGE: "zancada",
    Movement.RUNNING: "carrera",
    Movement.JUMP: "salto",
    Movement.DEADLIFT: "peso muerto",
}

QUESTIONS: dict[Language, dict[str, ChatIntent]] = {
    "en": {
        "what did you notice": "observation",
        "what did the assessment show": "observation",
        "what does that mean": "observation",
        "explain the assessment": "observation",
        "why this practice": "recommendation",
        "why was this recommended": "recommendation",
        "what should i focus on": "cue",
        "give me a coaching cue": "cue",
        "what are my restrictions": "safety",
        "what is the safety message": "safety",
    },
    "es": {
        "que observaste": "observation",
        "que mostro la evaluacion": "observation",
        "que significa eso": "observation",
        "explica la evaluacion": "observation",
        "por que esta practica": "recommendation",
        "por que se recomendo esto": "recommendation",
        "en que debo concentrarme": "cue",
        "dame una indicacion": "cue",
        "cuales son mis restricciones": "safety",
        "cual es el mensaje de seguridad": "safety",
    },
}


def question_intent(question: str, language: Language) -> ChatIntent:
    normalized = unicodedata.normalize("NFKD", question.casefold())
    plain = "".join(char for char in normalized if not unicodedata.combining(char))
    return QUESTIONS[language].get(" ".join(plain.strip("¿?¡!. ").split()), "unsupported")


def finding_language(match: PracticeMatch, language: Language) -> CoachingLanguage:
    catalog = SPANISH_FINDINGS if language == "es" else FINDING_LANGUAGE
    return catalog[match.recommendation.finding_code]


def safety_text(safety: SafetyDecision, language: Language) -> str:
    if safety.escalation_message:
        text = safety.escalation_message
        if language == "es":
            text = SPANISH_SAFETY.get(text, text)
        if safety.status == "caution" and safety.restricted_movements:
            if language == "es":
                movements = ", ".join(SPANISH_MOVEMENTS[movement] for movement in safety.restricted_movements)
                return f"{text} Movimientos restringidos por SAFE-GATE: {movements}."
            movements = ", ".join(safety.restricted_movements)
            return f"{text} Movements restricted by SAFE-GATE: {movements}."
        return text
    if language == "es":
        return "La comprobación de seguridad del prototipo ha terminado. La autorización médica requiere una evaluación profesional."
    return "The prototype safety check is complete. Medical clearance requires a professional assessment."


def no_guidance_text(result: Evaluation, language: Language) -> str:
    if result.decision.status == "blocked":
        if result.safety.status in ("consult", "urgent"):
            return safety_text(result.safety, language)
        if language == "es":
            return "SAFE-GATE restringió el movimiento evaluado. " + safety_text(result.safety, language)
        return result.decision.message + " " + safety_text(result.safety, language)
    if language == "es":
        if result.decision.status == "no_matching_practice":
            return "La biblioteca no tiene una práctica disponible para estas observaciones y restricciones."
        return "La evaluación no aporta observaciones suficientemente fiables para orientar la práctica."
    return result.decision.message


def stop_text(language: Language) -> str:
    if language == "es":
        return "Detente si aparecen o empeoran los síntomas. Detente si pierdes el equilibrio o el control."
    return " ".join(STOP_CONDITIONS)


def practice_text(match: PracticeMatch, language: Language) -> str | None:
    details = match.practice.details
    sentences = (*details.safety_restrictions, *details.instructions)
    if language == "es":
        if any(sentence not in SPANISH_PRACTICE_TEXT for sentence in sentences):
            return None
        sentences = tuple(SPANISH_PRACTICE_TEXT[sentence] for sentence in sentences)
    return " ".join((*sentences, stop_text(language)))


def recommendation_text(match: PracticeMatch, language: Language, emphasis: str = "observation") -> str:
    wording = finding_language(match, language)
    first, second = (wording.focus, wording.observation) if emphasis == "focus" else (wording.observation, wording.focus)
    objective = match.practice.details.objective
    if language == "es":
        objective = SPANISH_PRACTICE_TEXT.get(objective, "")
    return " ".join(filter(None, (first, second, objective)))


def assessment_text(result: Evaluation, language: Language) -> str:
    if not result.matches:
        return no_guidance_text(result, language)
    return " ".join(finding_language(match, language).observation for match in result.matches)
