# NAVILINK SIF / NAVILINK 125: finishing the job

This branch (`claude/navilink-handoff`) only holds notes and a helper script. It is not code for the pull request:
never merge it and never open a pull request from it.

| Branch on your fork | What it is |
| --- | --- |
| `navilink` | Your original two commits, untouched (a39a8aa) |
| `claude/tender-bohr-d4qhck` | The version to test and submit: `d0333e4 feat(add)` + `b6f4d59 fix: tidy override code` + `8753a9c fix: describe override duration change` + `23bc8ce fix: follow overrides set on the thermostat` on top of master 5102e1c |
| `claude/navilink-handoff` | This: `HANDOFF.md`, `PROMPT_TESTING.md`, `scripts/device_picture.py` |

Files of the pull request: `src/devices/atlantic.ts` (+15 lines) and `src/lib/atlantic.ts` (new, 617 lines).

## What changed overnight (`b6f4d59`)

I reviewed the override code against the style used in the repository and kept the changes small:

- `updateRunningOverride` takes `{temperature, duration}` instead of two optional positional arguments.
- The start temperature of an override is a single `newTemperature ?? validateNumber(state...)` expression.
- Clearer descriptions for `temperature_setpoint_hold_temperature` and `temperature_setpoint_hold_duration`.
  The duration one also says that changing it restarts the countdown from the new value (`8753a9c`, after you
  confirmed it in the Atlantic app).
- `23bc8ce`, at your request: `temperature_setpoint_hold_temperature` follows the overrides started or changed on
  the wall thermostat or in the app, so Zigbee2MQTT never shows another temperature than the running override.
  The hold and the setpoint are only trusted when they arrive together: when the interface reports one of them
  alone, both are read. This also puts the hold back to false if the interface doesn't report the end of an
  override. With no stored temperature at all, an override starts at the current setpoint.
  Checked with a simulated interface in 21 cases, with the reports in every order. Not yet on the real devices.
- Kept as is, on purpose: the `zclCommand(..., true, Zcl.FrameType.SPECIFIC)` of the schedule. `endpoint.command()`
  never checks the status, and `src/converters/toZigbee.ts` uses the same call for the same reason.

`pnpm run build`, `pnpm run check`, `pnpm test` (1562 tests) and `pnpm bench` pass. The behaviour was checked with
mocked devices only: nothing ran on real hardware since your last test of the `navilink` branch.

## Steps, in order

### 1. Test on your PC

Start Claude Code in WSL, in your clone of the fork, and paste `PROMPT_TESTING.md` (from this branch):

```bash
git fetch origin claude/navilink-handoff claude/tender-bohr-d4qhck
```

```bash
git show origin/claude/navilink-handoff:PROMPT_TESTING.md
```

It backs up your setup first, loads the branch build into Zigbee2MQTT, runs the test matrix with you and restores
everything at the end. Plan on half a day: overrides run for an hour at least, and some tests need you to look at
the wall thermostat or the Atlantic app.

Fixes found while testing are committed on top of `claude/tender-bohr-d4qhck` (locally, nothing is pushed
without your OK).

### 2. Rewrite the comments in your own words

The [AI policy](https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/AI_POLICY.md) treats code comments
like any other communication: they must be yours. Go through every `//` comment and JSDoc block of
`src/lib/atlantic.ts` (about 25: lines 26, 57-63, 176, 198-201, 248, 317, 332, 380-384, 419, 431, 441, 470, 479,
492, 512, 526, 529, 553, 557, 623, 636) and reword, shorten or delete them. The code must still explain the
surprising parts (why a converter per key, why no optimistic state, why the mode check, why polling).

### 3. Squash into one commit, on top of the latest master

```bash
git remote add upstream https://github.com/Koenkk/zigbee-herdsman-converters.git
```

```bash
git fetch upstream master
```

```bash
git checkout -b atlantic-navilink origin/claude/tender-bohr-d4qhck
```

If the tests added local commits, check out your local branch instead of `origin/claude/tender-bohr-d4qhck`.

```bash
git reset --soft "$(git merge-base HEAD upstream/master)"
```

```bash
git commit -m "feat(add): NAVILINK SIF, NAVILINK 125"
```

```bash
git rebase upstream/master
```

Disclose the AI help in the commit as you prefer, for example with a `Co-authored-by: Claude <noreply@anthropic.com>`
line. The `Claude-Session` links of my commits point to a private page, no need to keep them.

The pre-commit hook runs the checks; otherwise run them yourself:

```bash
pnpm install && pnpm run build && pnpm run check && pnpm test
```

```bash
git push -u origin atlantic-navilink
```

A new branch keeps `navilink` as it is. Pushing to `navilink` instead works too, with `--force-with-lease`.

### 4. Ask before opening the pull request

The AI policy requires a maintainer's permission on the related issue before an AI-assisted pull request is posted.
I found no issue for these devices (search for "Navilink" in
[Koenkk/zigbee2mqtt issues](https://github.com/Koenkk/zigbee2mqtt/issues) yourself, my search was limited).
Open a "New device support" issue in your own words: the devices, what you reverse-engineered and tested, that the
code was written with AI assistance and is ready, and ask whether a pull request is welcome. Wait for the answer.

### 5. Pictures

The pull request check (`.github/scripts/device_picture.cjs`) needs, for each model, a 512x512 PNG with a
transparent background, dropped into the pull request description. `scripts/device_picture.py` makes one from any
product photo. In WSL:

```bash
python3 -m venv ~/picture-venv && ~/picture-venv/bin/pip install "rembg[cpu]" pillow
```

```bash
~/picture-venv/bin/python scripts/device_picture.py /mnt/c/Users/YOU/Downloads/navilink125.jpg /mnt/c/Users/YOU/Downloads/NAVILINK-125.png
```

```bash
~/picture-venv/bin/python scripts/device_picture.py /mnt/c/Users/YOU/Downloads/sif.jpg /mnt/c/Users/YOU/Downloads/NAVILINK-SIF.png
```

- The default method (rembg) handles any background; it downloads its model from GitHub the first time.
- For a photo on a plain white background, `--method white` is often cleaner on white devices and needs no rembg.
- The script prints `OK, ready to drop into the pull request` when the file passes the same rules as the check.
  Still open the PNG on a dark background: rembg can eat light parts of a white device. Try the other method then.
- Keep the file names: GitHub uses them as alt text, which is one of the ways the check finds the model.
- Photos: the vendor's product page or a shop for the NAVILINK 125. The SIF interface is rarely shown on its own:
  a photo of yours on a white sheet of paper works well with `--method white`.

### 6. Open the pull request

From `ahouziaux:atlantic-navilink` to `Koenkk:master`, title exactly:

```
feat(add): NAVILINK SIF, NAVILINK 125
```

The description must be in your own words (AI policy), so here is only what the check needs and what is worth
covering. Structure:

```markdown
(your text)

- NAVILINK SIF: (drag NAVILINK-SIF.png here)
- NAVILINK 125: (drag NAVILINK-125.png here)

(how AI was used, in your words)
```

Points worth covering, to write in your words:

- What each device is: the SIF is the interface wired to the boiler or heat pump and holds the setpoints, modes,
  schedule and absence; the 125 is the wall thermostat, a remote with a temperature sensor.
- What you tested on: SIF + NAVILINK 125, with your boiler or heat pump model. The device reports
  `NAVILINK 125/225`; the 225 (heating and cooling) was not tested, hence the model `NAVILINK 125` and no cooling.
- How you found the manufacturer-specific attributes and commands (sniffing, the app, trial and error...).
- Overrides follow the Atlantic app: only in schedule mode, 60 min by default, 60 to 1440 min by steps of 60,
  changing the temperature of a running override keeps its countdown, changing its duration restarts the countdown
  from the new value (the interface does it, like the app). One message example:
  `{"temperature_setpoint_hold_temperature": 21, "temperature_setpoint_hold_duration": 120, "temperature_setpoint_hold": true}`
- Why errors instead of silent behaviour: in manual mode the interface drops the hold but keeps the new setpoint for
  good; in schedule mode without override it puts the schedule setpoint back right away.
- During an override, `occupied_heating_setpoint` changes the override temperature, so a thermostat card works.
- `temperature_setpoint_hold_temperature` follows overrides set on the wall thermostat or in the app (no desync),
  and an override started without any temperature keeps the current setpoint.
- The schedule format (`06:00/20 22:00/19`, 15 min steps, 8 transitions) and why it is polled.
- Absence dates are local time, like on the thermostat.
- The wall thermostat refuses reporting configurations (NOT_AUTHORIZED), so it is only bound.
- AI disclosure: what you did (reverse engineering, design, tests on the real devices) and what the AI did
  (review, refactoring, mocked tests). Mention the permission given in the issue.

The checks to expect: PR title, device picture, build, Biome check, tests, benchmarks.

### 7. After the merge (optional)

The zigbee2mqtt.io device pages are generated from the definitions. Notes (override rules, schedule format) can be
added later with a pull request to the zigbee2mqtt.io repository.

## Questions only the real devices can answer

These are in the test prompt too; their answers may change the code or the pull request description.

1. Answered: changing the duration of a running override restarts the countdown from the new duration (Atlantic
   app). The description says so, the test only confirms it with Zigbee2MQTT.
2. Unknown, the test session will find out: what does `temperature_setpoint_hold_duration` read when no override runs (right after pairing)?
3. Unknown, the test session will find out: does the interface report the end of an override on its own
   (`tempSetpointHold` back to 0)? Less critical now: the setpoint report at the end triggers a read of the hold.
4. Does the wall thermostat keep sending its temperature with binding only, over hours?
5. Decided: an override started without any temperature (none in the message, none stored) keeps the current
   setpoint. Since the stored temperature follows every override, this only happens before the first one.
