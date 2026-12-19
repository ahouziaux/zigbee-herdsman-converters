# Prompt: test the NAVILINK support on the real devices

Paste everything below the line into Claude Code, started in WSL in the clone of the fork
(`ahouziaux/zigbee-herdsman-converters`).

---

You are testing a zigbee-herdsman-converters change on real hardware, on my PC, before I open a pull request
upstream. Zigbee2MQTT runs in WSL on this Windows PC. The devices are an Atlantic Group NAVILINK SIF (interface
wired to the boiler or heat pump, it holds the setpoints, modes, schedule and absence) and a NAVILINK 125 wall
thermostat (a remote with a temperature sensor, it reports `NAVILINK 125/225`).

The code is on `origin/claude/tender-bohr-d4qhck` (on top of master 5102e1c): `src/devices/atlantic.ts`
and `src/lib/atlantic.ts`. My original version is on `origin/navilink`. Read `src/lib/atlantic.ts` in full before
you start, and `AGENTS.md`, `AI_POLICY.md`. `HANDOFF.md` on `origin/claude/navilink-handoff` has the context.

## Rules

- This is my home heating. Back up before changing anything, restore everything at the end, and ask me before
  anything that lasts or that I would feel: heating off (`system_mode: off`), hot water off, an absence that runs
  now, mode changes longer than a test. Tell me before each long wait.
- Never print secrets (MQTT password, network key, `configuration.yaml` secrets).
- Only restart Zigbee2MQTT, never WSL (`wsl --shutdown` would detach a USB coordinator shared with usbipd).
- Don't push, don't post anything on GitHub, don't write the pull request text: the AI policy wants my own words.
  Collect facts in your report, I will write.
- Fixes: commit them locally on top of `claude/tender-bohr-d4qhck`, small and in the style of the file, run
  `pnpm run build && pnpm run check && pnpm test` before each commit, and tell me what changed and why. Don't add
  tests (`AGENTS.md`: device additions don't need them). Don't add code comments: I write them myself.
- Record evidence for every test: the MQTT messages and the relevant Zigbee2MQTT log lines (debug level shows the
  ZCL reads and writes, so you can tell when nothing was sent).

## 0. Discover the setup

Find out, and show me before going on:

- How Zigbee2MQTT is installed and started (git clone + pnpm/npm, Docker, systemd, pm2, by hand), its version and
  data folder. The `zigbee-herdsman-converters` and `zigbee-herdsman` versions it loads.
- The MQTT broker (host, port, user; not the password), the base topic, whether Home Assistant discovery is on.
- The friendly names of the two devices.
- How I loaded the `navilink` branch while developing it: ask me, and reuse that method if it still fits.
- Whether `mosquitto_sub`/`mosquitto_pub` are available (`sudo apt install mosquitto-clients`, ask first).

## 1. Back up

- Stop nothing yet. Copy the data folder (`configuration.yaml`, `database.db`, `state.json`, `coordinator_backup.json`)
  to a dated backup folder.
- Save the current device state to a file: the full `<base>/<SIF>` payload, then read and save the seven schedules
  (`<base>/<SIF>/get` with `{"schedule_monday": ""}`, etc.; answers arrive as `schedule_*` in the state), the
  absence settings, hot water, anticipation, `system_mode`, `programming_operation_mode`, `occupied_heating_setpoint`.
- Note the log level, to put it back at the end.

## 2. Load the branch build

```bash
git fetch origin claude/tender-bohr-d4qhck && git checkout claude/tender-bohr-d4qhck
```

```bash
pnpm install && pnpm run build && pnpm run check && pnpm test
```

Then make Zigbee2MQTT load this build. Prefer my own method from step 0. Otherwise:

- Check compatibility first: this build is `zigbee-herdsman-converters` 26.144.0 and needs `zigbee-herdsman` ^11.4.0.
  If the Zigbee2MQTT install is much older, stop and ask me (updating Zigbee2MQTT is my call).
- Native install: find the folder Zigbee2MQTT really loads (`node -p "require.resolve('zigbee-herdsman-converters/package.json')"`
  from the Zigbee2MQTT folder, follow pnpm symlinks), rename its `dist` to `dist.orig` and copy this build's `dist`
  in place (it includes `models-index.json`). Restoring = renaming back.
- Docker: mount this build's `dist` over `/app/node_modules/zigbee-herdsman-converters/dist`, read only, by changing
  the compose file or run command (back it up first).
- Last resort: an external converter, which would need the library inlined. Ask me before going that way.

Set the log level to debug (`<base>/bridge/request/options` with `{"options": {"advanced": {"log_level": "debug"}}}`,
or `configuration.yaml`), restart Zigbee2MQTT and check the startup log has no error about Atlantic or NAVILINK.

## 3. What the code is supposed to do

Test against this, and tell me when the device disagrees: then the code or this spec is wrong.

Override (`temperature_setpoint_hold`, schedule mode only), designed to match the Atlantic app:

- `temperature_setpoint_hold: true` starts an override at `temperature_setpoint_hold_temperature` (from the same
  message, else from the state, else the current setpoint) for `temperature_setpoint_hold_duration` minutes from
  the same message, else 60. One write with the three attributes, then a read of the duration, the hold and the
  setpoint.
- Durations: 60 to 1440 by steps of 60. Anything else throws one error and sends nothing. A duration left in the
  state is never reused to start an override.
- While an override runs: a new temperature only writes the setpoint; a new duration only writes the duration (then
  reads it back); `temperature_setpoint_hold: true` alone sends nothing. A new duration makes the interface restart
  the countdown from that value (like the Atlantic app, already seen); a new temperature keeps the countdown going.
- `temperature_setpoint_hold_temperature` alone, no override running: stored for the next override, nothing sent.
- `temperature_setpoint_hold_duration` alone, no override running: error ("No override is running...").
- `temperature_setpoint_hold: false`: writes 0, the schedule resumes.
- In manual mode (`programming_operation_mode: setpoint`) `temperature_setpoint_hold: true` throws ("Overrides need
  schedule mode..."), because the interface would drop the hold but keep the setpoint for good.
- No optimistic state for the hold: its value comes from the interface's report or read.
- `temperature_setpoint_hold_temperature` is the temperature of the running or last override, wherever it was set:
  Zigbee2MQTT, the wall thermostat or the app. It is taken from frames that carry both the hold (1) and the
  setpoint. When the interface reports only one of them, both are read (only for reports, never for read
  responses, so no loop). When an override ends, the value stays the one of the override, never the schedule's.

`occupied_heating_setpoint`:

- Manual mode: written (Zigbee2MQTT rounds to 0.5).
- Schedule mode without override: error ("The setpoint follows the schedule..."), the interface would put the
  schedule setpoint back.
- Schedule mode during an override: written, then the hold and the setpoint are read back, and
  `temperature_setpoint_hold_temperature` takes the setpoint read; the duration is not touched.

Absence: `away_mode: ON` writes `away_preset_temperature` (10-35, 0.5 steps) and the period from `away_start` /
`away_end` (`2027-02-14 18:30`, local time, no time zone conversion; no start = the current hour, no end = never).
`OFF` writes 0 and an empty period. `away_status` is off / running / planned (unknown values are left out). When the
absence ends, `away_start` / `away_end` are cleared, unless new dates were entered meanwhile.

Schedule: `schedule_<day>` like `06:00/20 08:15/18 22:00/19`. Times by 15 min steps, increasing, 1 to 8 transitions
after 00:00, temperatures 10-35 by 0.5. A leading `00:00/x` (what reads return: the temperature carried over from
the previous day) is accepted and dropped. A write is followed by reads of that day and of the next one. Polled every
`schedule_poll_interval` seconds (device option, default 3600, 0 disables), because the interface does not report
changes made on the wall thermostat.

Others: `running_state` comes from `heatingRequest`; `hot_water` and `anticipation` are ON/OFF; the energy values
are kWh (reporting at most every 10 s, at 0.1 kWh changes); water setpoints report at 0.1 °C changes; the wall
thermostat only gets a binding for its temperature (it refuses reporting configurations).

## 4. Test matrix

Run the tests, grouped to limit the waiting: start the long ones (override expiry) while you run short ones that
don't conflict. Note the time and the remaining minutes when it matters.

### A. Pairing and configure

1. Reconfigure both devices (`<base>/bridge/request/device/configure`, `{"id": "<friendly name>"}`): success, no
   NOT_AUTHORIZED, log every read and reporting setup.
2. The exposes in `<base>/bridge/devices`. SIF: climate (local temperature, occupied heating setpoint, system mode
   off/heat, running state idle/heat), `programming_operation_mode`, `temperature_setpoint_hold`,
   `temperature_setpoint_hold_temperature`, `temperature_setpoint_hold_duration`,
   `temperature_setpoint_hold_remaining`, `away_mode`, `away_status`, `away_preset_temperature`, `away_start`,
   `away_end`, seven `schedule_*`, `anticipation`, `hot_water`, `water_temperature_setpoint`,
   `water_temperature_setpoint_max`, four energy values, identify; option `schedule_poll_interval`. Wall thermostat:
   identify, temperature. Report anything missing or extra.
3. Leftover state keys of the old branch (`override_temperature`, `override_remaining`, `away_temperature`...) in
   `state.json` or Home Assistant: list them, don't delete without asking.
4. Record what `temperature_setpoint_hold_duration` and `temperature_setpoint_hold_remaining` read when no override
   runs.

### B. Override, schedule mode

1. `{"temperature_setpoint_hold_temperature": 21, "temperature_setpoint_hold": true}`: override of 60 min, setpoint
   21 on the wall thermostat and in the app, remaining about 60.
2. Wait a few minutes, then `{"temperature_setpoint_hold_temperature": 22}`: only the setpoint is written, the
   remaining time keeps counting down (not reset to 60).
3. `{"temperature_setpoint_hold_duration": 180}`: only the duration is written and read back, and
   `temperature_setpoint_hold_remaining` restarts from about 180 (the countdown restarts from the new duration, as in
   the Atlantic app). Check how fast the state shows the new remaining time.
4. `{"occupied_heating_setpoint": 20.5}`: written, `temperature_setpoint_hold_temperature` becomes 20.5, duration
   and remaining unchanged. Also 20.3: what the interface keeps, and what the state shows.
5. `{"temperature_setpoint_hold": true}` alone: nothing sent, no error.
6. Same keys in another order in one message (`{"temperature_setpoint_hold": true, "temperature_setpoint_hold_duration": 120}`
   and the reverse): same result.
7. `{"temperature_setpoint_hold": false}`: the schedule resumes, setpoint back to the schedule value, the hold
   reported false, remaining 0.
8. `{"temperature_setpoint_hold_temperature": 19, "temperature_setpoint_hold_duration": 1440, "temperature_setpoint_hold": true}`:
   a 24 h override in one write; then stop it.
9. `{"temperature_setpoint_hold_temperature": 20}` with no override: nothing sent; then
   `{"temperature_setpoint_hold": true}`: starts at 20 for 60 min (even if 1440 is still in the state).
10. Wrong durations, with `temperature_setpoint_hold: true` and alone during an override: 0, 30, 59, 90, 1441, 1500,
    -60, "abc", null. One error each, nothing written, no override started or changed.
11. Wrong temperatures (9.5, 35.5, 21.3, "abc"), with the hold and alone: an error, nothing written. Note how many
    error lines one message gives (one per converter that saw the bad value is acceptable, report it).
12. `{"temperature_setpoint_hold_duration": 120}` with no override: the "No override is running" error.
13. `{"occupied_heating_setpoint": 21}` with no override: the "follows the schedule" error, nothing written.
14. `{"temperature_setpoint_hold": false, "temperature_setpoint_hold_duration": 90}`: the override stops, no error
    (the duration is ignored when stopping).
15. An override started on the wall thermostat, then one from the Atlantic app: the state follows (hold, duration,
    remaining, setpoint) and `temperature_setpoint_hold_temperature` takes the override temperature. Change the
    temperature on the thermostat during the override: it follows again. Then change its temperature and its
    duration from Zigbee2MQTT, and stop it: `temperature_setpoint_hold_temperature` keeps the override value, not
    the schedule setpoint. Note in which order the interface reports the hold and the setpoint, at the start and at
    the end, and the reads they trigger.
16. Restart Zigbee2MQTT during an override: the state after the restart is right.
17. Let a 60 min override end on its own: the hold goes back to false (reported by the interface, or read after the
    setpoint report: note which), the setpoint goes back to the schedule, `temperature_setpoint_hold_temperature`
    keeps the override value.
18. During an override, switch to manual mode, then back: what the interface does with the override, and whether the
    state follows. Same with an absence starting during an override.
19. Right after a fresh restart with no `temperature_setpoint_hold_temperature` in the state (only if it can be
    cleared safely, ask me): `{"temperature_setpoint_hold": true}` starts an override at the current setpoint,
    for 60 min.

### C. Manual mode

1. `{"programming_operation_mode": "setpoint"}`, then `{"occupied_heating_setpoint": 20}`: written, it stays.
2. `{"temperature_setpoint_hold": true}`: the "Overrides need schedule mode" error, nothing written.
3. `{"temperature_setpoint_hold_temperature": 21}` and `{"temperature_setpoint_hold_duration": 120}`: the first one
   only stored, the second one the "No override is running" error.
4. Values off limits: 9, 36, and 20.3 (rounded by Zigbee2MQTT): report what is sent and what the state shows.
5. Back to `schedule`: the setpoint follows the schedule again.
6. `system_mode` off then heat, only after asking me.

### D. Absence

Use dates in the future, never an absence that runs now without asking.

1. `{"away_preset_temperature": 16, "away_start": "<tomorrow> 10:00", "away_end": "<tomorrow> 18:00", "away_mode": "ON"}`:
   `away_status` planned, the dates read back identical, the same times on the wall thermostat and in the app (no time zone shift).
2. `{"away_mode": "OFF"}`: status off, dates cleared, `away_preset_temperature` not published as 0.
3. Errors, nothing written: end before start, `2027-02-30 10:00`, `tomorrow`, `2027-02-14T25:00`, ON without any
   `away_preset_temperature` (if the state can be without it), preset 9.5 or 35.5.
4. An absence set on the wall thermostat or in the app: the state follows (status, temperature, dates).
5. With my OK, an absence running now (no start, end in two hours): status running, start at the current hour, hot
   water off during it (as the description says); then cancel it and check everything comes back.

### E. Schedule

1. Read the seven days, compare with the wall thermostat or the app.
2. Pick a day, save it, write `06:00/20 08:15/18 17:30/20.5 22:00/18`: read back identical, with a leading `00:00/x`;
   the next day's `00:00` follows the new last temperature.
3. Errors, nothing written: 9 transitions, `07:10/20`, `22:00/18 06:00/20`, `24:00/18`, `06:00/9`, `06:00/20.3`,
   `06:00-20`, an empty string, `00:00/19` alone.
4. Exactly 8 transitions: accepted.
5. Write back the saved day exactly as it was read (with its `00:00/x`): identical to the start.
6. Change a day on the wall thermostat with `schedule_poll_interval` set to 60: the state follows within a minute.
   Then 0: no more polling (debug log). Put the option back as it was.

### F. The rest

1. `anticipation` OFF then ON (or the reverse), reported, put back.
2. `hot_water` OFF then ON, reported, put back. Ask first.
3. `running_state` follows heating: in manual mode, a setpoint above then below the room temperature.
4. Water setpoints and energy values: compare with the app; check the reports are not spammy over an hour (debug log).
   Count the reads triggered by hold or setpoint reports over an hour too (expected: a few, at each setpoint change
   and at the periodic reports), and check no read is ever triggered by a read response.
5. `temperature_setpoint_hold_remaining` counts down during an override.
6. Identify on both devices.
7. The wall thermostat temperature keeps updating over a few hours (binding only).
8. Gets: `{"running_state": ""}`, `{"temperature_setpoint_hold": ""}`, `{"away_mode": ""}`, the energy values, the water
   setpoints: each answers.
9. Home Assistant, if discovery is on: the climate entity, its target temperature in each mode (error in schedule mode
   without override, OK during an override), the hold switch, the config entities. No duplicates.

## 5. Restore

Put back the schedules, the absence settings, hot water, anticipation, the modes and setpoint, the poll option and
the log level from the backup. Ask me whether to keep the branch build loaded or to restore the original `dist`.
Compare the final state with the saved one and show me the differences.

## 6. Report

Write `NAVILINK_TEST_REPORT.md` at the root of the clone (don't commit it), with:

- the setup found, how the build was loaded and how to undo it;
- a table: test id, result (pass / fail / different from the spec / not run and why), evidence;
- the answers to the open questions (I don't know them): idle duration and remaining (A4), end of override
  reported or not (B17), wall thermostat over time (F7), mode change and absence during an override (B18);
- each fix committed, with the reason, and the checks run;
- facts I may want in the pull request description (as notes, I write the text).

Then tell me what is left before I can squash and open the pull request (see `HANDOFF.md`).
