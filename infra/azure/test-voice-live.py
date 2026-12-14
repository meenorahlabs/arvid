"""Test Arvid's live transcription (Voice Live) on your Azure resource.

Usage:
  python3 test-voice-live.py <clip.wav> [endpoint] [language]

The clip must be a WAV file: 24 kHz, mono, 16-bit.
The endpoint is the voiceLive endpoint from ai.json, for example
wss://acme-arvid-ai.services.ai.azure.com/voice-live/realtime.
Without it, the script reads ./ai.json (azure.voiceLive.endpoint).
The language is optional, for example en or nb.
Needs the websockets package (README: python3 -m venv .venv, then .venv/bin/pip install websockets). Run `az login` first. The token is never printed.
"""
import asyncio
import base64
import json
import subprocess
import sys
import wave

import websockets

API_VERSION = "2026-04-10"
SESSION_MODEL = "gpt-5.6-terra"
TRANSCRIPTION_MODEL = "mai-transcribe-2"


def token():
    try:
        return subprocess.run(
            ["az", "account", "get-access-token", "--resource", "https://cognitiveservices.azure.com",
             "--query", "accessToken", "-o", "tsv"],
            capture_output=True, text=True, check=True).stdout.strip()
    except subprocess.CalledProcessError as e:
        sys.exit(f"Run `az login` first: {e.stderr.strip()}")


def endpoint_from_file():
    try:
        with open("ai.json") as f:
            cfg = json.load(f)
    except FileNotFoundError:
        sys.exit("No ai.json here; give the endpoint: test-voice-live.py <clip.wav> <endpoint>")
    return cfg["azure"]["voiceLive"]["endpoint"], cfg["azure"]["voiceLive"].get("phraseList", [])


async def main(clip, endpoint=None, language=None):
    phrases = []
    if not endpoint:
        endpoint, phrases = endpoint_from_file()
    try:
        with wave.open(clip) as w:
            if not (w.getframerate() == 24000 and w.getsampwidth() == 2 and w.getnchannels() == 1):
                sys.exit("The clip must be 24 kHz, mono, 16-bit WAV.")
            pcm = w.readframes(w.getnframes())
    except wave.Error:
        sys.exit("The clip must be 24 kHz, mono, 16-bit WAV.")

    url = f"{endpoint}?api-version={API_VERSION}&model={SESSION_MODEL}"
    try:
        ws = await websockets.connect(url, additional_headers={"Authorization": f"Bearer {token()}"},
                                      max_size=None, open_timeout=30)
    except websockets.InvalidStatus as e:
        body = e.response.body.decode("utf-8", "replace")[:500] if e.response.body else ""
        sys.exit(f"Handshake failed, HTTP {e.response.status_code}: {body}")

    transcription = {"model": TRANSCRIPTION_MODEL}
    if language:
        transcription["language"] = language
    if phrases:
        transcription["phrase_list"] = phrases

    async with ws:
        await ws.send(json.dumps({"type": "session.update", "session": {
            "modalities": ["text"],
            "input_audio_sampling_rate": 24000,
            "input_audio_format": "pcm16",
            "input_audio_transcription": transcription,
            "turn_detection": {"type": "server_vad", "silence_duration_ms": 500, "create_response": False},
        }}))

        async def sender():
            chunk = 24000 * 2 // 10  # 100 ms
            for i in range(0, len(pcm), chunk):
                await ws.send(json.dumps({"type": "input_audio_buffer.append",
                                          "audio": base64.b64encode(pcm[i:i + chunk]).decode()}))
                await asyncio.sleep(0.1)
            silence = base64.b64encode(b"\x00" * chunk).decode()
            for _ in range(20):  # 2 s of silence so the turn ends
                await ws.send(json.dumps({"type": "input_audio_buffer.append", "audio": silence}))
                await asyncio.sleep(0.1)

        send_task = asyncio.create_task(sender())
        loop = asyncio.get_running_loop()
        deadline = loop.time() + len(pcm) / 48000 + 25
        got = False
        while loop.time() < deadline:
            try:
                msg = await asyncio.wait_for(ws.recv(), timeout=2)
            except asyncio.TimeoutError:
                if got and send_task.done():
                    break
                continue
            except websockets.ConnectionClosed as e:
                print(f"Connection closed: {e.code} {e.reason}")
                break
            ev = json.loads(msg)
            typ = ev.get("type", "")
            if typ == "error":
                print("Error:", json.dumps(ev.get("error", ev)))
                break
            if typ == "session.updated":
                model = ev.get("session", {}).get("input_audio_transcription", {}).get("model")
                print(f"Session ready, transcription model: {model}")
            elif typ == "conversation.item.input_audio_transcription.completed":
                print("Transcript:", ev.get("transcript", ""))
                got = True
                if send_task.done():
                    break
        send_task.cancel()
        if not got:
            print("No transcript came back.")
            sys.exit(1)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    asyncio.run(main(*sys.argv[1:4]))
