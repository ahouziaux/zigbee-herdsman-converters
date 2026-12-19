import {Zcl} from "zigbee-herdsman";

import * as tz from "../converters/toZigbee";
import * as exposes from "./exposes";
import {logger} from "./logger";
import * as m from "./modernExtend";
import type {Fz, KeyValue, ModernExtend, Tz, Zh} from "./types";
import * as utils from "./utils";

const NS = "zhc:atlantic";
const e = exposes.presets;
const ea = exposes.access;
const manufacturerCode = Zcl.ManufacturerCode.ATLANTIC_GROUP;

interface NavilinkHvacThermostat {
    attributes: {
        awayPeriod: Buffer;
        awayActive: number;
        awayTemperature: number;
        overrideRemaining: number;
        anticipation: number;
        heatingRequest: number;
        waterSetpointMax: number;
        waterSetpoint: number;
    };
    // Fz.Converter derives payload types from `commands`, including server-to-client commands.
    commands: {
        getDaySchedule: {days: number; program: number};
        dayScheduleRsp: {schedule: Buffer};
    };
    commandResponses: {
        dayScheduleRsp: {schedule: Buffer};
    };
}

interface NavilinkMetering {
    attributes: {
        heatingMonth: number;
        hotWaterMonth: number;
        heatingYear: number;
        hotWaterYear: number;
    };
    commands: never;
    commandResponses: never;
}

interface NavilinkHotWater {
    attributes: {
        hotWater: number;
    };
    commands: never;
    commandResponses: never;
}

type NavilinkFz = Fz.Converter<"hvacThermostat", NavilinkHvacThermostat, ["attributeReport", "readResponse"]>;

/** Limits announced and enforced by the interface */
const SETPOINT = {min: 10, max: 35, step: 0.5};
/** The interface only keeps overrides of whole hours, it drops the other ones (30 or 90 minutes) right away */
const OVERRIDE_DURATION = {min: 60, max: 1440, step: 60, default: 60};
/** The interface announces at most 8 transitions a day, the wall thermostat sets their times by steps of 15 minutes */
const SCHEDULE = {maxTransitions: 8, stepMinutes: 15};
/** 1 = heating, 2 = cooling */
const HEATING_PROGRAM = 1;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const REPORTING = {min: "MIN", max: "1_HOUR", change: 1} as const;
const REPORTING_TEMPERATURE = {min: "MIN", max: "1_HOUR", change: 10} as const;
const REPORTING_ENERGY = {min: "10_SECONDS", max: "1_HOUR", change: 100} as const;

const validateNumber = (value: unknown, {min, max, step}: {min: number; max: number; step: number}, name: string): number => {
    const number = utils.toNumber(value, name);
    if (!utils.isInRange(min, max, number) || number % step !== 0) {
        throw new Error(`${name} must be between ${min} and ${max} in steps of ${step}, got ${value}`);
    }
    return number;
};

const addClusters = (): ModernExtend[] => [
    m.deviceAddCustomCluster("hvacThermostat", {
        name: "hvacThermostat",
        ID: Zcl.Clusters.hvacThermostat.ID,
        attributes: {
            awayPeriod: {name: "awayPeriod", ID: 0x4110, type: Zcl.DataType.OCTET_STR, manufacturerCode, write: true},
            awayActive: {name: "awayActive", ID: 0x4111, type: Zcl.DataType.UINT8, manufacturerCode},
            awayTemperature: {name: "awayTemperature", ID: 0x4113, type: Zcl.DataType.INT16, manufacturerCode, write: true},
            overrideRemaining: {name: "overrideRemaining", ID: 0x4210, type: Zcl.DataType.UINT16, manufacturerCode},
            anticipation: {name: "anticipation", ID: 0x4240, type: Zcl.DataType.UINT8, manufacturerCode, write: true},
            heatingRequest: {name: "heatingRequest", ID: 0x4251, type: Zcl.DataType.UINT8, manufacturerCode},
            waterSetpointMax: {name: "waterSetpointMax", ID: 0x4268, type: Zcl.DataType.INT16, manufacturerCode},
            waterSetpoint: {name: "waterSetpoint", ID: 0x426b, type: Zcl.DataType.INT16, manufacturerCode},
        },
        commands: {
            getDaySchedule: {
                name: "getDaySchedule",
                ID: 0x41,
                parameters: [
                    {name: "days", type: Zcl.DataType.UINT8},
                    {name: "program", type: Zcl.DataType.UINT8},
                ],
            },
        },
        commandsResponse: {
            dayScheduleRsp: {name: "dayScheduleRsp", ID: 0x40, parameters: [{name: "schedule", type: Zcl.BuffaloZclDataType.BUFFER}]},
        },
    }),
    m.deviceAddCustomCluster("seMetering", {
        name: "seMetering",
        ID: Zcl.Clusters.seMetering.ID,
        attributes: {
            heatingMonth: {name: "heatingMonth", ID: 0x4010, type: Zcl.DataType.UINT32, manufacturerCode},
            hotWaterMonth: {name: "hotWaterMonth", ID: 0x4014, type: Zcl.DataType.UINT32, manufacturerCode},
            heatingYear: {name: "heatingYear", ID: 0x401e, type: Zcl.DataType.UINT32, manufacturerCode},
            hotWaterYear: {name: "hotWaterYear", ID: 0x4024, type: Zcl.DataType.UINT32, manufacturerCode},
        },
        commands: {},
        commandsResponse: {},
    }),
    m.deviceAddCustomCluster("navilinkHotWater", {
        name: "navilinkHotWater",
        ID: 0xfc01,
        manufacturerCode,
        attributes: {
            hotWater: {name: "hotWater", ID: 0x0010, type: Zcl.DataType.UINT8, write: true},
        },
        commands: {},
        commandsResponse: {},
    }),
];

const runningState = (): ModernExtend => ({
    isModernExtend: true,
    fromZigbee: [
        {
            cluster: "hvacThermostat",
            type: ["attributeReport", "readResponse"],
            convert: (model, msg, publish, options, meta) => {
                if (msg.data.heatingRequest !== undefined) return {running_state: msg.data.heatingRequest > 0 ? "heat" : "idle"};
            },
        } satisfies NavilinkFz,
    ],
    toZigbee: [
        {
            key: ["running_state"],
            convertGet: async (entity, key, meta) => {
                await entity.read<"hvacThermostat", NavilinkHvacThermostat>("hvacThermostat", ["heatingRequest"]);
            },
        },
    ],
    configure: [
        m.setupConfigureForReporting<"hvacThermostat", NavilinkHvacThermostat>("hvacThermostat", "heatingRequest", {
            config: REPORTING,
            access: ea.GET,
        }),
    ],
});

const readOverrideState = async (endpoint: Zh.Endpoint) => {
    const {programingOperMode, tempSetpointHold, occupiedHeatingSetpoint} = await endpoint.read("hvacThermostat", [
        "programingOperMode",
        "tempSetpointHold",
        "occupiedHeatingSetpoint",
    ]);
    const scheduleMode = (programingOperMode & 1) === 1;
    return {scheduleMode, overrideRunning: scheduleMode && tempSetpointHold === 1, setpoint: occupiedHeatingSetpoint};
};

const updateRunningOverride = async (endpoint: Zh.Endpoint, {temperature, duration}: {temperature?: number; duration?: number}) => {
    if (temperature !== undefined) await endpoint.write("hvacThermostat", {occupiedHeatingSetpoint: temperature * 100});
    if (duration !== undefined) {
        await endpoint.write("hvacThermostat", {tempSetpointHoldDuration: duration});
        await endpoint.read("hvacThermostat", ["tempSetpointHoldDuration"]);
    }
};

/** In schedule mode the interface accepts a new setpoint, then puts the one of the schedule back, unless an override is running. */
const setpoint = (): ModernExtend => ({
    isModernExtend: true,
    toZigbee: [
        {
            ...tz.thermostat_occupied_heating_setpoint,
            convertSet: async (entity, key, value, meta) => {
                utils.assertEndpoint(entity);
                const {scheduleMode, overrideRunning} = await readOverrideState(entity);
                if (scheduleMode && !overrideRunning) {
                    throw new Error(
                        "The setpoint follows the schedule, use temperature_setpoint_hold or change programming_operation_mode to setpoint",
                    );
                }
                const result = await tz.thermostat_occupied_heating_setpoint.convertSet(entity, key, value, meta);
                if (overrideRunning) await entity.read("hvacThermostat", ["tempSetpointHold", "occupiedHeatingSetpoint"]);
                return result;
            },
        },
    ],
});

/**
 * Temporary override of the schedule. Temperature, duration and hold have to be sent in one write.
 * In manual mode the interface drops the hold but keeps the new setpoint for good, hence the mode check.
 */
const override = (): ModernExtend => ({
    isModernExtend: true,
    exposes: [
        e
            .binary("temperature_setpoint_hold", ea.ALL, true, false)
            .withDescription("Temporary override of the schedule, only available in schedule mode"),
        e
            .numeric("temperature_setpoint_hold_temperature", ea.STATE_SET)
            .withUnit("°C")
            .withValueMin(SETPOINT.min)
            .withValueMax(SETPOINT.max)
            .withValueStep(SETPOINT.step)
            .withDescription("Temperature of the running or last override. Changes the running override, or is used when the next one starts"),
        e
            .numeric("temperature_setpoint_hold_duration", ea.STATE_SET)
            .withUnit("min")
            .withValueMin(OVERRIDE_DURATION.min)
            .withValueMax(OVERRIDE_DURATION.max)
            .withValueStep(OVERRIDE_DURATION.step)
            .withDescription(
                `Duration of the override. Changing it while the override runs restarts the countdown from the new value. An override started without a duration in the same message lasts ${OVERRIDE_DURATION.default} min`,
            ),
    ],
    fromZigbee: [
        {
            cluster: "hvacThermostat",
            type: ["attributeReport", "readResponse"],
            convert: (model, msg, publish, options, meta) => {
                const {tempSetpointHold, occupiedHeatingSetpoint} = msg.data;
                if (tempSetpointHold === undefined || occupiedHeatingSetpoint === undefined) {
                    if (msg.type === "attributeReport" && (tempSetpointHold !== undefined || occupiedHeatingSetpoint !== undefined)) {
                        msg.endpoint.read("hvacThermostat", ["tempSetpointHold", "occupiedHeatingSetpoint"]).catch((error) => {
                            logger.warning(`Failed to read the override of '${meta.device.ieeeAddr}': ${error}`, NS);
                        });
                    }
                    return;
                }
                if (tempSetpointHold === 1) return {temperature_setpoint_hold_temperature: occupiedHeatingSetpoint / 100};
            },
        } satisfies Fz.Converter<"hvacThermostat", undefined, ["attributeReport", "readResponse"]>,
    ],
    toZigbee: [
        {
            key: ["temperature_setpoint_hold"],
            convertSet: async (entity, key, value, meta) => {
                const tempSetpointHold = utils.getFromLookup(value, {false: 0, true: 1}, undefined, true);
                // No optimistic state, the interface may still refuse: its report tells
                if (tempSetpointHold === 0) {
                    await entity.write("hvacThermostat", {tempSetpointHold});
                    return;
                }
                const {temperature_setpoint_hold_temperature: temperature, temperature_setpoint_hold_duration: duration} = meta.message;
                const newTemperature =
                    temperature === undefined ? undefined : validateNumber(temperature, SETPOINT, "temperature_setpoint_hold_temperature");
                const newDuration =
                    duration === undefined ? undefined : validateNumber(duration, OVERRIDE_DURATION, "temperature_setpoint_hold_duration");
                utils.assertEndpoint(entity);
                const {scheduleMode, overrideRunning, setpoint} = await readOverrideState(entity);
                if (!scheduleMode) throw new Error("Overrides need schedule mode, change occupied_heating_setpoint instead");
                if (overrideRunning) {
                    await updateRunningOverride(entity, {temperature: newTemperature, duration: newDuration});
                    return;
                }
                const startTemperature = validateNumber(
                    newTemperature ?? meta.state.temperature_setpoint_hold_temperature ?? setpoint / 100,
                    SETPOINT,
                    "temperature_setpoint_hold_temperature",
                );
                await entity.write("hvacThermostat", {
                    tempSetpointHoldDuration: newDuration ?? OVERRIDE_DURATION.default,
                    occupiedHeatingSetpoint: startTemperature * 100,
                    tempSetpointHold,
                });
                await entity.read("hvacThermostat", ["tempSetpointHoldDuration", "tempSetpointHold", "occupiedHeatingSetpoint"]);
            },
            convertGet: async (entity, key, meta) => {
                await entity.read("hvacThermostat", ["tempSetpointHold", "tempSetpointHoldDuration", "occupiedHeatingSetpoint"]);
            },
        },
        {
            key: ["temperature_setpoint_hold_temperature"],
            convertSet: async (entity, key, value, meta) => {
                const temperature = validateNumber(value, SETPOINT, key);
                if (meta.message.temperature_setpoint_hold === undefined) {
                    utils.assertEndpoint(entity);
                    if ((await readOverrideState(entity)).overrideRunning) await updateRunningOverride(entity, {temperature});
                }
                return {state: {temperature_setpoint_hold_temperature: temperature}};
            },
        },
        {
            key: ["temperature_setpoint_hold_duration"],
            convertSet: async (entity, key, value, meta) => {
                if (meta.message.temperature_setpoint_hold !== undefined) return;
                const duration = validateNumber(value, OVERRIDE_DURATION, key);
                utils.assertEndpoint(entity);
                if (!(await readOverrideState(entity)).overrideRunning) {
                    throw new Error(
                        "No override is running: send the duration together with temperature_setpoint_hold, or change it once the override runs",
                    );
                }
                await updateRunningOverride(entity, {duration});
            },
        },
    ] satisfies Tz.Converter[],
    configure: [
        m.setupConfigureForReporting("hvacThermostat", "tempSetpointHold", {config: REPORTING, access: ea.GET}),
        m.setupConfigureForReporting("hvacThermostat", "programingOperMode", {config: REPORTING}),
        m.setupConfigureForReading("hvacThermostat", ["tempSetpointHoldDuration"]),
    ],
});

const EPOCH_2000 = Date.UTC(2000, 0, 1) / 1000;
const NO_END = 0xffffffffffffffffn;

/** "2027-02-14 18:30" to seconds since 2000. The interface uses local time, so there is no time zone conversion. */
const parseDate = (value: unknown, name: string): number => {
    const match = typeof value === "string" ? value.trim().match(/^(20\d{2}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/) : undefined;
    const time = match ? Date.parse(`${match[1]}T${match[2]}:00Z`) : Number.NaN;
    if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== match[1]) {
        throw new Error(`${name} must be a date like 2027-02-14 18:30, got '${value}'`);
    }
    return time / 1000 - EPOCH_2000;
};

const formatDate = (seconds: bigint): string => {
    if (seconds === 0n || seconds === NO_END) return "";
    return new Date((Number(seconds) + EPOCH_2000) * 1000).toISOString().slice(0, 16).replace("T", " ");
};

/** Start and end of the absence. Starts at the current hour without a start date, never ends without an end date. */
const buildAwayPeriod = (start: unknown, end: unknown): Buffer => {
    const now = new Date();
    const from = start
        ? parseDate(start, "away_start")
        : Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours()) / 1000 - EPOCH_2000;
    const to = end ? parseDate(end, "away_end") : undefined;
    if (to !== undefined && to <= from) throw new Error("away_end must be after away_start");
    const period = Buffer.alloc(16);
    period.writeBigUInt64LE(BigInt(from), 0);
    period.writeBigUInt64LE(to === undefined ? NO_END : BigInt(to), 8);
    return period;
};

const away = (): ModernExtend => ({
    isModernExtend: true,
    exposes: [
        e
            .binary("away_mode", ea.ALL, "ON", "OFF")
            .withDescription(
                "Absence, running or planned. ON uses away_preset_temperature, away_start and away_end. Hot water is off during the absence. occupied_heating_setpoint is not changed by it",
            ),
        e.enum("away_status", ea.STATE, ["off", "running", "planned"]).withDescription("Status of the absence"),
        e
            .away_preset_temperature()
            .withValueMin(SETPOINT.min)
            .withValueMax(SETPOINT.max)
            .withValueStep(SETPOINT.step)
            .withDescription("Setpoint during the absence, applied when away_mode is set to ON"),
        e
            .text("away_start", ea.STATE_SET)
            .withDescription("Start of the absence, example: 2027-02-14 18:30. Empty = now. Applied when away_mode is set to ON"),
        e
            .text("away_end", ea.STATE_SET)
            .withDescription("End of the absence, example: 2027-02-21 17:00. Empty = no end. Applied when away_mode is set to ON"),
    ],
    fromZigbee: [
        {
            cluster: "hvacThermostat",
            type: ["attributeReport", "readResponse"],
            convert: (model, msg, publish, options, meta) => {
                const result: KeyValue = {};
                const {awayActive, awayTemperature, awayPeriod} = msg.data;
                if (awayActive !== undefined) {
                    result.away_mode = awayActive === 0 ? "OFF" : "ON";
                    const status = utils.getFromLookup(awayActive, {0: "off", 1: "running", 2: "planned"}, null);
                    if (status !== null) result.away_status = status;
                }
                // 0 is only a step of the cancellation, the wall thermostat puts the last temperature back
                if (awayTemperature !== undefined && awayTemperature > 0) result.away_preset_temperature = awayTemperature / 100;
                if (awayActive === 0) {
                    // The interface keeps the dates of a finished absence, they must not be used for the next one.
                    // Dates entered since then are kept.
                    if (meta.state.away_mode !== "OFF") Object.assign(result, {away_start: "", away_end: ""});
                } else if (awayPeriod?.length === 16) {
                    result.away_start = formatDate(awayPeriod.readBigUInt64LE(0));
                    result.away_end = formatDate(awayPeriod.readBigUInt64LE(8));
                }
                return result;
            },
        } satisfies NavilinkFz,
    ],
    toZigbee: [
        {
            key: ["away_mode"],
            convertSet: async (entity, key, value, meta) => {
                utils.assertString(value, key);
                const payload = utils.getFromLookup(value, {
                    ON: () => {
                        const {away_preset_temperature: temperature, away_start: start, away_end: end} = {...meta.state, ...meta.message};
                        return {
                            awayTemperature: validateNumber(temperature, SETPOINT, "away_preset_temperature") * 100,
                            awayPeriod: buildAwayPeriod(start, end),
                        };
                    },
                    OFF: () => ({awayTemperature: 0, awayPeriod: Buffer.alloc(16)}),
                })();
                await entity.write<"hvacThermostat", NavilinkHvacThermostat>("hvacThermostat", payload);
            },
            convertGet: async (entity, key, meta) => {
                await entity.read<"hvacThermostat", NavilinkHvacThermostat>("hvacThermostat", ["awayActive", "awayTemperature", "awayPeriod"]);
            },
        },
        {
            key: ["away_preset_temperature"],
            convertSet: (entity, key, value, meta) => ({state: {away_preset_temperature: validateNumber(value, SETPOINT, key)}}),
        },
        // One converter each: Zigbee2MQTT uses a converter only once per message
        ...["away_start", "away_end"].map(
            (name): Tz.Converter => ({
                key: [name],
                convertSet: (entity, key, value, meta) => {
                    if (value) parseDate(value, key);
                    return {state: {[key]: value || ""}};
                },
            }),
        ),
    ] satisfies Tz.Converter[],
    configure: [
        // Not awayTemperature and awayPeriod: repeating them would erase the values entered for the next absence
        m.setupConfigureForReporting<"hvacThermostat", NavilinkHvacThermostat>("hvacThermostat", "awayActive", {config: REPORTING}),
        async (device, coordinatorEndpoint, definition) => {
            await device
                .getEndpoint(1)
                .read<"hvacThermostat", NavilinkHvacThermostat>("hvacThermostat", ["awayActive", "awayTemperature", "awayPeriod"]);
        },
    ],
});

/** Payload: transition count, day bitmap, program, temperature at midnight, then time in minutes and temperature of each transition. */
const parseDaySchedule = (data: Buffer): KeyValue => {
    const count = data[0];
    if (data.length !== 5 + count * 4) throw new Error(`Unexpected schedule length: ${data.toString("hex")}`);
    const transitions = [`00:00/${data.readInt16LE(3) / 100}`];
    for (let i = 5; i < data.length; i += 4) {
        const minutes = data.readUInt16LE(i);
        const time = [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, "0")).join(":");
        transitions.push(`${time}/${data.readInt16LE(i + 2) / 100}`);
    }
    return Object.fromEntries(DAYS.filter((_, i) => data[1] & (1 << i)).map((day) => [`schedule_${day}`, transitions.join(" ")]));
};

const buildDaySchedule = (value: string): {transitionTime: number; heatSetpoint: number}[] => {
    const transitions = value
        .trim()
        .split(/\s+/)
        .map((transition) => {
            const match = transition.match(/^([01]\d|2[0-3]):([0-5]\d)\/(\d+(?:\.\d+)?)$/);
            if (!match) throw new Error(`Invalid schedule: '${transition}' is not like 06:00/20`);
            const transitionTime = Number(match[1]) * 60 + Number(match[2]);
            if (transitionTime % SCHEDULE.stepMinutes !== 0) {
                throw new Error(`Invalid schedule: times go by steps of ${SCHEDULE.stepMinutes} minutes`);
            }
            return {transitionTime, heatSetpoint: validateNumber(match[3], SETPOINT, "Invalid schedule: temperature") * 100};
        });
    if (transitions.some((t, i) => i > 0 && t.transitionTime <= transitions[i - 1].transitionTime)) {
        throw new Error("Invalid schedule: times must be in increasing order");
    }
    // Part of what the interface returns, but it can't be sent: a day starts with the last temperature of the previous one
    if (transitions[0].transitionTime === 0) transitions.shift();
    if (transitions.length < 1 || transitions.length > SCHEDULE.maxTransitions) {
        throw new Error(`Invalid schedule: 1 to ${SCHEDULE.maxTransitions} transitions after 00:00 are needed`);
    }
    return transitions;
};

const readDaySchedule = async (endpoint: Zh.Endpoint | Zh.Group, day: number) => {
    // The answer has its own sequence number, so it can't be awaited: it is handled by fromZigbee
    await endpoint.command<"hvacThermostat", "getDaySchedule", NavilinkHvacThermostat>(
        "hvacThermostat",
        "getDaySchedule",
        {days: 1 << day, program: HEATING_PROGRAM},
        {manufacturerCode, disableDefaultResponse: true},
    );
};

const readWeekSchedule = async (device: Zh.Device) => {
    for (let day = 0; day < DAYS.length; day++) await readDaySchedule(device.getEndpoint(1), day);
};

/** Read with the manufacturer specific command, which also gives the temperature at midnight, written with the standard one. */
const schedule = (): ModernExtend => ({
    isModernExtend: true,
    exposes: [...DAYS.slice(1), DAYS[0]].map((day) =>
        e
            .text(`schedule_${day}`, ea.ALL)
            .withDescription(
                `Heating schedule for ${day.charAt(0).toUpperCase() + day.slice(1)}, example: "06:00/20 22:00/19". The temperature at 00:00 comes from the previous day`,
            )
            .withCategory("config"),
    ),
    fromZigbee: [
        {
            cluster: "hvacThermostat",
            type: ["commandDayScheduleRsp"],
            convert: (model, msg, publish, options, meta) => {
                if (msg.data.schedule[2] === HEATING_PROGRAM) return parseDaySchedule(msg.data.schedule);
            },
        } satisfies Fz.Converter<"hvacThermostat", NavilinkHvacThermostat, ["commandDayScheduleRsp"]>,
    ],
    // One converter a day: Zigbee2MQTT uses a converter only once per message
    toZigbee: DAYS.map(
        (name, day): Tz.Converter => ({
            key: [`schedule_${name}`],
            convertSet: async (entity, key, value, meta) => {
                utils.assertEndpoint(entity);
                utils.assertString(value, key);
                const transitions = buildDaySchedule(value);
                await entity.zclCommand(
                    "hvacThermostat",
                    "setWeeklySchedule",
                    {numoftrans: transitions.length, dayofweek: 1 << day, mode: HEATING_PROGRAM, transitions},
                    {},
                    undefined,
                    true, // throw when the interface refuses
                    Zcl.FrameType.SPECIFIC,
                );
                // No optimistic state: read back what is stored, also for the next day which may start at another temperature
                await readDaySchedule(entity, day);
                await readDaySchedule(entity, (day + 1) % DAYS.length);
            },
            convertGet: async (entity, key, meta) => {
                await readDaySchedule(entity, day);
            },
        }),
    ),
    configure: [readWeekSchedule],
});

const energy = (name: string, attribute: keyof NavilinkMetering["attributes"], description: string): ModernExtend =>
    m.numeric<"seMetering", NavilinkMetering>({
        name,
        cluster: "seMetering",
        attribute,
        access: "STATE_GET",
        reporting: REPORTING_ENERGY,
        unit: "kWh",
        scale: 1000,
        description,
    });

/** Interface wired to the boiler or heat pump. It holds the setpoint and the modes, the wall thermostat is only its remote. */
export const navilinkInterface = (): ModernExtend[] => [
    ...addClusters(),
    m.identify(),
    // runningState is unsupported and runningMode only follows systemMode, running_state is mapped from heatingRequest instead
    m.thermostat({
        localTemperature: {},
        setpoints: {values: {occupiedHeatingSetpoint: SETPOINT}, toZigbee: {skip: true}},
        systemMode: {values: ["off", "heat"]},
        runningState: {values: ["idle", "heat"], toZigbee: {skip: true}, configure: {skip: true}},
        programmingOperationMode: {values: ["setpoint", "schedule"]},
    }),
    runningState(),
    setpoint(),
    override(),
    m.numeric<"hvacThermostat", NavilinkHvacThermostat>({
        name: "temperature_setpoint_hold_remaining",
        cluster: "hvacThermostat",
        attribute: "overrideRemaining",
        access: "STATE_GET",
        reporting: REPORTING,
        unit: "min",
        description: "Time left before the schedule resumes",
    }),
    away(),
    schedule(),
    m.binary<"hvacThermostat", NavilinkHvacThermostat>({
        name: "anticipation",
        cluster: "hvacThermostat",
        attribute: "anticipation",
        valueOn: ["ON", 1],
        valueOff: ["OFF", 0],
        reporting: REPORTING,
        entityCategory: "config",
        description: "Starts heating early, so that the temperature of the schedule is reached on time",
    }),
    m.binary<"navilinkHotWater", NavilinkHotWater>({
        name: "hot_water",
        cluster: "navilinkHotWater",
        attribute: "hotWater",
        valueOn: ["ON", 1],
        valueOff: ["OFF", 0],
        reporting: REPORTING,
        description: "Domestic hot water production",
    }),
    m.numeric<"hvacThermostat", NavilinkHvacThermostat>({
        name: "water_temperature_setpoint",
        cluster: "hvacThermostat",
        attribute: "waterSetpoint",
        access: "STATE_GET",
        reporting: REPORTING_TEMPERATURE,
        unit: "°C",
        scale: 100,
        description: "Heating water temperature requested from the boiler, 0 when no heat is requested",
    }),
    m.numeric<"hvacThermostat", NavilinkHvacThermostat>({
        name: "water_temperature_setpoint_max",
        cluster: "hvacThermostat",
        attribute: "waterSetpointMax",
        access: "STATE_GET",
        reporting: REPORTING_TEMPERATURE,
        unit: "°C",
        scale: 100,
        entityCategory: "diagnostic",
        description: "Highest heating water temperature requested from the boiler",
    }),
    energy("heating_energy_month", "heatingMonth", "Heating energy used this month"),
    energy("heating_energy_year", "heatingYear", "Heating energy used this year"),
    energy("hot_water_energy_month", "hotWaterMonth", "Hot water energy used this month"),
    energy("hot_water_energy_year", "hotWaterYear", "Hot water energy used this year"),
    // The interface does not announce schedule changes made on the wall thermostat
    m.poll({
        key: "schedule",
        option: e
            .numeric("schedule_poll_interval", ea.SET)
            .withUnit("s")
            .withValueMin(0)
            .withDescription("Polling interval of the schedule (default: 3600 s, 0 to disable)"),
        defaultIntervalSeconds: 3600,
        poll: readWeekSchedule,
    }),
];

/** Externally powered wall thermostat. It refuses reporting configurations (NOT_AUTHORIZED), so only bind. */
export const navilinkWallThermostat = (): ModernExtend[] => [
    m.identify(),
    m.temperature({reporting: false}),
    m.bindCluster({cluster: "msTemperatureMeasurement", clusterType: "input"}),
];
