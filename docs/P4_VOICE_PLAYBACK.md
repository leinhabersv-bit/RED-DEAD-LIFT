# P4 voice playback acceptance

Run the checklist on a laptop and a phone using the P4 coaching build and a synthetic squat with the trusted handoff. Enable browser network throttling or have the local mock hold and release the speech response so you can repeat races. Record device, browser, build, locale, HTTP result, and observed playback. Keep credentials and assessment data out of captures.

## Playback and cancellation

Render the SAFE-GATE or chat visual restriction as soon as it arrives. Keep the current restriction and Stop action visible while speech loads or plays. Chat follows `conversation_id` and assessment speech follows the assessment references described in the [integration API](external-ai-integration.md).

Use one playback controller per signed-in UI. Capture the owner, route, conversation or assessment, safety revision, locale, and a local playback generation at the start of each audio request. On Stop, new symptoms, safety change, locale change, sign-out, route exit, or a new play request, increment the generation, abort the audio fetch, pause and clear the audio element, and revoke its object URL. Do the symptoms cancellation as soon as the user reports symptoms, before submitting the update. On response, check the captured generation and context before decoding, before calling `play()`, and before applying any async result to the view. When speech returns a new restriction, apply it immediately and clear the old clip. On sign-out, also clear chat state. On blocked autoplay, leave the text visible and require an explicit Play action.

| Step | Operator action | Expected result |
| --- | --- | --- |
| 1 | Disable ElevenLabs. Open the synthetic assessment. Ask “What did the assessment show?” and then “Give me a coaching cue.” Press Play. | Both answers and the visual safety message appear. Speech reports text fallback. No sound plays. |
| 2 | Use a local audio test fixture or the approved live run. Start a clean conversation in English, press Play for a supported cue, then switch to Spanish and ask “Dame una indicación.” Press Play in Spanish. | English playback stops on the switch. The same conversation ID remains in use, and the Spanish answer and restriction appear in Spanish. Only the current locale plays. |
| 3 | Throttle or hold a cue response. Report new symptoms, release the response, then repeat while a clip is already playing. | Playback stops as soon as the symptom is reported. Play stays disabled pending a fresh safety result, and the delayed or old clip stays silent. |
| 4 | Start a cue. While its request is held, revise the safety state using the synthetic account in another tab. Refresh safety and release the response. Repeat while a clip is playing. | The updated restriction displays as soon as received, audio stops immediately, and the late MP3 cannot start or restore outdated text. The backend also withholds in-flight audio when it sees the new safety decision. |
| 5 | Start a slow cue and sign out. Repeat with a clip already playing. Sign in as synthetic user B and try user A's conversation ID. | Pending and playing audio stop, chat and restrictions from A disappear, and the foreign ID returns 404 for both chat and speech. |
| 6 | While a clip is pending, navigate away. Repeat while it is playing and use Back. Try the explicit Stop action during playback. | The old clip stops and the late response stays silent. Returning to the page starts silent. |
| 7 | Simulate a timeout, a 429 with `Retry-After: 7`, and an HTTP 200 with invalid MP3 bytes. Try Play with missing configuration too. | The localized visual and response text stay visible and no clip starts. The 429 exposes the provider hint. The UI sends no automatic synthesis retries. |
| 8 | Ask for a diagnosis or clearance, then try an urgent synthetic hold. Attempt to play a movement cue and then explicitly request the localized safety message. | The unsupported question shows a refusal. The hold shows immediately and disables movement playback. Optional safety audio requires a separate Play action. |
| 9 | Send a follow-up or speech request through a different worker, after restart, or after the 20-minute conversation lifetime. | A private 404 prompts a fresh safety context and a new conversation. The previous response and audio remain invalid. |

## Restricted ElevenLabs smoke

1. Get P5 or the account owner's approval for the exact voice ID, model ID, TTS access, English and Spanish coverage, voice rights, retention, and two billable requests. Use an isolated development runner and a scoped credential. ElevenLabs documents model capabilities and limits on zero retention. [Models](https://elevenlabs.io/docs/api-reference/models/list) · [Create speech](https://elevenlabs.io/docs/api-reference/text-to-speech/convert)
2. From the repo root run `.venv/Scripts/python.exe -m backend.scripts.smoke_elevenlabs`. It uses the real application route with a disposable repository and checks the two fixed synthetic messages with provider traffic disabled.
3. Once approved, set `SAFEMOVE_ENV=development`, `SAFEMOVE_ENABLE_MOCK=0`, `ELEVENLABS_ENABLED=1`, the approved `ELEVENLABS_VOICE_ID` and `ELEVENLABS_MODEL_ID`, and the scoped `ELEVENLABS_API_KEY` in the isolated process. From the same repo root, run the command below. Use a new directory under a private location outside version control. The runner verifies the exact IDs, sends one request per locale through `/api/voice/speak`, and stops on the first failure. No assessment identifying data or free-form text is sent.

   ```powershell
   .venv/Scripts/python.exe -m backend.scripts.smoke_elevenlabs --live --voice '<approved-voice-id>' --model '<approved-model-id>' --output '<new-private-directory>'
   ```

4. Listen to `en.mp3` and `es.mp3`. Compare against the exact English and Spanish text in the smoke runner. Check that every sentence is audible, the language and pronunciation match, and playback stops cleanly. Record the test outcome and apply the agreed retention to the audio files. If a request fails, record its reason and reconcile usage before a further run.

## Deployment behavior

Conversation state and P5 provider admission are worker-local. The backend suite uses independent app instances over one repository to emulate worker routing and replacement. Confirm the same behavior on the agreed deployment target. Deploy without shared conversation storage when starting a new conversation after a boundary is acceptable.
