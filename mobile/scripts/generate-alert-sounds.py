#!/usr/bin/env python3
"""Generates the two Staff alert sounds into android/app/src/main/res/raw/:

    new_order.wav        a paid order landed in Incoming Orders
    order_cancelled.wav  the diner cancelled one inside the cancel window

Kept in the repo rather than committing an opaque binary with no history:
the sound is a design decision, and this is the only place its reasoning
and its parameters live. Re-run after editing; it is deterministic, so an
unchanged script reproduces a byte-identical file.

    python3 mobile/scripts/generate-alert-sounds.py

The two must be distinguishable from across a kitchen by someone who is
not looking at the phone — that is the whole point of a second sound, so
they are deliberately opposites: the new-order chime RISES and the
cancellation chime FALLS, and the cancellation one is shorter and drier.
Someone who learns one has learned the other.

Design, for anyone changing it later:

* **A rising C-major arpeggio (G5 -> C6 -> E6), struck twice.** Rising reads
  as "something arrived", not "something is wrong" — this fires on every
  paid order through a whole shift, so an alarm-like tone would become
  something staff resent and mute. The motif repeating is what catches
  someone mid-task: a single ding is easy to miss over a kitchen, a
  recognisable two-beat pattern is not.
* **784-1319 Hz.** Human hearing peaks around 2-4 kHz, but a kitchen's own
  noise (extraction fans, crockery) is broadband and loudest low down.
  Sitting the fundamentals just under 1.5 kHz with harmonics reaching above
  it keeps the sound audible over that without being shrill through a phone
  speaker.
* **Bell timbre: 3 inharmonic partials, fast attack, exponential decay.**
  A pure sine reads as a cheap beep and disappears into background noise;
  partials give it enough spectral content to stay recognisable, and the
  decay keeps each strike short so the pattern stays crisp.
* **Peak-normalised to -3 dBFS, not 0.** Android mixes the notification
  channel's own volume on top; leaving headroom avoids clipping on the
  small, over-driven speakers these phones have.

For the cancellation sound specifically:

* **A falling minor third, twice (E6 -> C6, A5 -> F5).** Descending is the
  universal "undo/negative" shape and inverts the new-order motif exactly.
  Minor, but not a dissonant buzzer: a cancellation is a normal, allowed
  thing a diner did within the rules, not an error anyone should feel
  alarmed by.
* **Shorter decay and a quicker pattern.** It needs to say "stop" and get
  out of the way, where the arrival chime wants to be noticed and linger.

Both are well under 2s. Android truncates a notification sound at around
30s, so length is not a constraint here — brevity is, because these play
many times an hour.
"""

import math
import struct
import wave
from pathlib import Path

SAMPLE_RATE = 44_100
RAW_DIR = Path(__file__).resolve().parents[1] / "android/app/src/main/res/raw"
PEAK = 0.708  # -3 dBFS

SOUNDS = {
    # G5, C6, E6 — a rising major arpeggio, struck twice.
    "new_order.wav": {
        "motif_hz": [783.99, 1046.50, 1318.51],
        "note_seconds": 0.20,
        # Gap between the two strikes. Long enough to read as two deliberate
        # beats rather than an echo, short enough to stay one event.
        "repeat_gap_seconds": 0.16,
        "tail_seconds": 0.35,
        "decay": 1.0,
    },
    # E6 -> C6 then A5 -> F5: two falling minor thirds, stepping down. The
    # exact inversion of the arrival motif, and shorter.
    "order_cancelled.wav": {
        "motif_hz": [1318.51, 1046.50],
        "note_seconds": 0.15,
        "repeat_gap_seconds": 0.10,
        "tail_seconds": 0.22,
        # Faster decay — drier and more clipped, so it reads as "stop"
        # rather than ringing on like the arrival chime.
        "decay": 1.7,
        "second_strike_hz": [880.00, 698.46],
    },
}


def bell(frequency: float, seconds: float, decay: float = 1.0) -> list[float]:
    """One struck note: inharmonic partials under a fast-attack envelope."""
    # Ratios above the fundamental. Slightly inharmonic (2.01, 2.99) rather
    # than exact octaves/fifths — real struck metal is, and the tiny
    # detuning is what stops this sounding like a synthesiser.
    partials = [(1.0, 1.0), (2.01, 0.45), (2.99, 0.22)]
    samples = []
    total = int(seconds * SAMPLE_RATE)
    for n in range(total):
        t = n / SAMPLE_RATE
        # 4ms attack, so the onset is sharp without a click.
        attack = min(1.0, t / 0.004)
        # Higher partials decay faster, as they do on a real bell.
        value = sum(
            amplitude * math.sin(2 * math.pi * frequency * ratio * t) * math.exp(-t * decay * (7.0 + 5.0 * ratio))
            for ratio, amplitude in partials
        )
        samples.append(attack * value)
    return samples


def render(spec: dict) -> list[float]:
    """Mix one sound's two strikes into a single mono track."""
    track: list[float] = []

    def add(samples: list[float], at: float) -> None:
        start = int(at * SAMPLE_RATE)
        needed = start + len(samples)
        if needed > len(track):
            track.extend([0.0] * (needed - len(track)))
        for i, value in enumerate(samples):
            track[start + i] += value

    note_seconds = spec["note_seconds"]
    tail_seconds = spec["tail_seconds"]
    decay = spec["decay"]
    # The cancellation sound steps its second strike DOWN to a lower pair
    # rather than repeating at pitch; the arrival sound repeats as-is.
    strikes = [spec["motif_hz"], spec.get("second_strike_hz", spec["motif_hz"])]
    motif_seconds = len(spec["motif_hz"]) * note_seconds

    for index, motif in enumerate(strikes):
        strike_at = index * (motif_seconds + spec["repeat_gap_seconds"])
        for position, frequency in enumerate(motif):
            # Notes overlap by design: each rings on under the next, which is
            # what makes the strikes read as one chime rather than separate
            # beeps.
            add(bell(frequency, note_seconds + tail_seconds, decay), strike_at + position * note_seconds)

    return track


def main() -> None:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    for filename, spec in SOUNDS.items():
        track = render(spec)
        scale = PEAK / max(abs(v) for v in track)
        frames = b"".join(struct.pack("<h", int(max(-1.0, min(1.0, v * scale)) * 32767)) for v in track)

        path = RAW_DIR / filename
        with wave.open(str(path), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(SAMPLE_RATE)
            out.writeframes(frames)

        print(f"wrote {path} ({len(frames) / 1024:.0f} KB, {len(track) / SAMPLE_RATE:.2f}s)")


if __name__ == "__main__":
    main()
