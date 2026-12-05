'use strict';

/**
 * Plugin API v3, phase D: the rules ClaudeWeb applies on install to `configSchema`,
 * `provides` and `dependencies`. Generated from the host's
 * app/server/modules/plugins/plugin-ecosystem-contract.ts with its types removed;
 * a host test checks that both give the same answers.
 */

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const PARTIAL_PATTERN = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
function parseSemver(input) {
    if (typeof input !== 'string') return null;
    const match = SEMVER_PATTERN.exec(input.trim());
    if (!match) return null;
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        patch: Number(match[3]),
        prerelease: match[4] ? match[4].split('.') : []
    };
}
function comparePrerelease(a, b) {
    if (a.length === 0 && b.length === 0) return 0;
    if (a.length === 0) return 1;
    if (b.length === 0) return -1;
    for(let index = 0; index < Math.max(a.length, b.length); index += 1){
        const left = a[index];
        const right = b[index];
        if (left === undefined) return -1;
        if (right === undefined) return 1;
        if (left === right) continue;
        const leftNumeric = /^\d+$/.test(left);
        const rightNumeric = /^\d+$/.test(right);
        if (leftNumeric && rightNumeric) return Number(left) - Number(right) < 0 ? -1 : 1;
        if (leftNumeric) return -1;
        if (rightNumeric) return 1;
        return left < right ? -1 : 1;
    }
    return 0;
}
function compareSemver(a, b) {
    const left = typeof a === 'string' ? parseSemver(a) : a;
    const right = typeof b === 'string' ? parseSemver(b) : b;
    if (!left || !right) return 0;
    for (const part of [
        'major',
        'minor',
        'patch'
    ]){
        if (left[part] !== right[part]) return left[part] < right[part] ? -1 : 1;
    }
    return comparePrerelease(left.prerelease, right.prerelease);
}
const version = (major, minor, patch, prerelease = [])=>({
        major,
        minor,
        patch,
        prerelease
    });
function expandComparator(token) {
    const match = /^(\^|~>?|>=|<=|>|<|=)?(.+)$/.exec(token);
    if (!match) return null;
    const op = match[1] ?? '';
    const partial = PARTIAL_PATTERN.exec(match[2]);
    if (!partial) return null;
    const read = (group)=>group === undefined || /^[xX*]$/.test(group) ? null : Number(group);
    const major = read(partial[1]);
    const minor = major === null ? null : read(partial[2]);
    const patch = minor === null ? null : read(partial[3]);
    const prerelease = partial[4] ? partial[4].split('.') : [];
    if (major === null) {
        return op === '>' || op === '<' ? [
            {
                op: '<',
                version: version(0, 0, 0)
            }
        ] : [];
    }
    const low = version(major, minor ?? 0, patch ?? 0, prerelease);
    switch(op){
        case '^':
            {
                const high = major > 0 || minor === null ? version(major + 1, 0, 0) : minor > 0 || patch === null ? version(0, minor + 1, 0) : version(0, 0, patch + 1);
                return [
                    {
                        op: '>=',
                        version: low
                    },
                    {
                        op: '<',
                        version: high
                    }
                ];
            }
        case '~':
        case '~>':
            return [
                {
                    op: '>=',
                    version: low
                },
                {
                    op: '<',
                    version: minor === null ? version(major + 1, 0, 0) : version(major, minor + 1, 0)
                }
            ];
        case '':
        case '=':
            if (minor === null) return [
                {
                    op: '>=',
                    version: version(major, 0, 0)
                },
                {
                    op: '<',
                    version: version(major + 1, 0, 0)
                }
            ];
            if (patch === null) return [
                {
                    op: '>=',
                    version: version(major, minor, 0)
                },
                {
                    op: '<',
                    version: version(major, minor + 1, 0)
                }
            ];
            return [
                {
                    op: '=',
                    version: low
                }
            ];
        case '>':
            if (minor === null) return [
                {
                    op: '>=',
                    version: version(major + 1, 0, 0)
                }
            ];
            if (patch === null) return [
                {
                    op: '>=',
                    version: version(major, minor + 1, 0)
                }
            ];
            return [
                {
                    op: '>',
                    version: low
                }
            ];
        case '>=':
            return [
                {
                    op: '>=',
                    version: low
                }
            ];
        case '<':
            return [
                {
                    op: '<',
                    version: low
                }
            ];
        case '<=':
            if (minor === null) return [
                {
                    op: '<',
                    version: version(major + 1, 0, 0)
                }
            ];
            if (patch === null) return [
                {
                    op: '<',
                    version: version(major, minor + 1, 0)
                }
            ];
            return [
                {
                    op: '<=',
                    version: low
                }
            ];
        default:
            return null;
    }
}
function parseRange(range) {
    const text = range.trim();
    if (text === '' || text === '*' || text === 'latest') return [
        []
    ];
    const sets = [];
    for (const part of text.split('||')){
        const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(part.trim());
        const tokens = hyphen ? [
            `>=${hyphen[1]}`,
            `<=${hyphen[2]}`
        ] : part.trim().replace(/(\^|~>?|>=|<=|>|<|=)\s+/g, '$1').split(/\s+/).filter(Boolean);
        const set = [];
        for (const token of tokens){
            const expanded = expandComparator(token);
            if (!expanded) return null;
            set.push(...expanded);
        }
        sets.push(set);
    }
    return sets;
}
function isValidSemverRange(range) {
    return typeof range === 'string' && range.length <= 128 && parseRange(range) !== null;
}
function semverSatisfies(input, range) {
    const target = typeof input === 'string' ? parseSemver(input) : input;
    const sets = typeof range === 'string' ? parseRange(range) : null;
    if (!target || !sets) return false;
    return sets.some((set)=>set.every(({ op, version: bound })=>{
            const order = compareSemver(target, bound);
            switch(op){
                case '<':
                    return order < 0;
                case '<=':
                    return order <= 0;
                case '>':
                    return order > 0;
                case '>=':
                    return order >= 0;
                default:
                    return order === 0;
            }
        }));
}
const CONFIG_SCHEMA_LIMITS = {
    schemaBytes: 32 * 1024,
    fields: 64,
    enumValues: 100,
    stringBytes: 64 * 1024,
    valuesBytes: 256 * 1024
};
const CONFIG_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const I18N_KEY_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const CONFIG_FORMATS = new Set([
    'uri',
    'email',
    'color',
    'date'
]);
const CONFIG_WIDGETS = new Set([
    'color',
    'slider',
    'textarea',
    'password',
    'file'
]);
const SCALAR_TYPES = new Set([
    'string',
    'number',
    'integer',
    'boolean'
]);
const isRecord = (value)=>Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const optionalText = (value, max)=>{
    if (value === undefined || value === null) return null;
    return typeof value === 'string' && value.length <= max ? value : false;
};
function normalizeField(key, raw, required, depth) {
    const where = `configSchema property "${key}"`;
    if (!CONFIG_KEY_PATTERN.test(key)) return `${where}: names are letters, digits and _ (starting with a letter), at most 64 characters`;
    if (!isRecord(raw)) return `${where} must be an object`;
    const enumValues = raw.enum;
    let type = raw.type;
    if (type === undefined && Array.isArray(enumValues) && enumValues.length > 0) {
        type = typeof enumValues[0] === 'number' ? 'number' : 'string';
    }
    if (typeof type !== 'string' || ![
        'string',
        'number',
        'integer',
        'boolean',
        'array',
        'object'
    ].includes(type)) {
        return `${where}: type must be string, number, integer, boolean, array or object`;
    }
    if (depth > 0 && (type === 'object' || type === 'array')) return `${where}: nested settings can only hold scalar values`;
    const title = optionalText(raw.title, 200);
    const description = optionalText(raw.description, 1000);
    if (title === false) return `${where}: title must be a string of at most 200 characters`;
    if (description === false) return `${where}: description must be a string of at most 1000 characters`;
    const i18n = raw['x-i18n'];
    if (i18n !== undefined && (typeof i18n !== 'string' || !I18N_KEY_PATTERN.test(i18n))) return `${where}: x-i18n must be a language-pack key prefix`;
    const field = {
        key,
        type: type,
        title,
        description,
        i18n: typeof i18n === 'string' ? i18n : null,
        required,
        secret: false,
        widget: null
    };
    const secret = raw['x-secret'];
    if (secret !== undefined && typeof secret !== 'boolean') return `${where}: x-secret must be a boolean`;
    if (secret === true) {
        if (type !== 'string' || depth > 0) return `${where}: only top-level string settings can be secret`;
        if (raw.default !== undefined) return `${where}: a secret cannot have a default (the manifest is not secret)`;
        field.secret = true;
    }
    const widget = raw['x-widget'];
    if (widget !== undefined) {
        if (typeof widget !== 'string' || !CONFIG_WIDGETS.has(widget)) return `${where}: x-widget must be one of ${[
            ...CONFIG_WIDGETS
        ].join(', ')}`;
        if (widget === 'slider' ? type !== 'number' && type !== 'integer' : type !== 'string') {
            return `${where}: x-widget "${widget}" does not fit a ${type} setting`;
        }
        if (widget === 'slider' && (typeof raw.minimum !== 'number' || typeof raw.maximum !== 'number')) {
            return `${where}: a slider needs minimum and maximum`;
        }
        field.widget = widget;
    }
    const finite = (name, integer = false)=>{
        const value = raw[name];
        if (value === undefined) return undefined;
        if (typeof value !== 'number' || !Number.isFinite(value) || integer && (!Number.isInteger(value) || value < 0)) {
            return `${where}: ${name} must be ${integer ? 'a non-negative integer' : 'a number'}`;
        }
        return value;
    };
    if (Array.isArray(enumValues)) {
        if (type === 'array' || type === 'object' || type === 'boolean') return `${where}: enum is for string and number settings (use items.enum for arrays)`;
        if (enumValues.length === 0 || enumValues.length > CONFIG_SCHEMA_LIMITS.enumValues) return `${where}: enum needs 1-${CONFIG_SCHEMA_LIMITS.enumValues} values`;
        const ok = enumValues.every((item)=>type === 'string' ? typeof item === 'string' : typeof item === 'number' && Number.isFinite(item) && (type !== 'integer' || Number.isInteger(item)));
        if (!ok) return `${where}: every enum value must be a ${type}`;
        field.enum = [
            ...enumValues
        ];
    } else if (enumValues !== undefined) {
        return `${where}: enum must be an array`;
    }
    if (type === 'string') {
        for (const name of [
            'minLength',
            'maxLength'
        ]){
            const value = finite(name, true);
            if (typeof value === 'string') return value;
            if (value !== undefined) field[name] = value;
        }
        if ((field.maxLength ?? 0) > CONFIG_SCHEMA_LIMITS.stringBytes) return `${where}: maxLength is at most ${CONFIG_SCHEMA_LIMITS.stringBytes}`;
        if (raw.pattern !== undefined) {
            if (typeof raw.pattern !== 'string' || raw.pattern.length > 500) return `${where}: pattern must be a string of at most 500 characters`;
            try {
                new RegExp(raw.pattern, 'u');
            } catch  {
                return `${where}: pattern is not a valid regular expression`;
            }
            field.pattern = raw.pattern;
        }
        if (raw.format !== undefined) {
            if (typeof raw.format !== 'string' || !CONFIG_FORMATS.has(raw.format)) return `${where}: format must be one of ${[
                ...CONFIG_FORMATS
            ].join(', ')}`;
            field.format = raw.format;
        }
    }
    if (type === 'number' || type === 'integer') {
        for (const name of [
            'minimum',
            'maximum',
            'multipleOf'
        ]){
            const value = finite(name);
            if (typeof value === 'string') return value;
            if (value !== undefined) field[name] = value;
        }
        if (field.multipleOf !== undefined && field.multipleOf <= 0) return `${where}: multipleOf must be positive`;
        if (field.minimum !== undefined && field.maximum !== undefined && field.minimum > field.maximum) return `${where}: minimum is above maximum`;
    }
    if (type === 'array') {
        const items = raw.items;
        if (!isRecord(items) || !Array.isArray(items.enum) || items.enum.length === 0 || items.enum.length > CONFIG_SCHEMA_LIMITS.enumValues) {
            return `${where}: array settings need items.enum with 1-${CONFIG_SCHEMA_LIMITS.enumValues} values`;
        }
        const itemType = items.type ?? (typeof items.enum[0] === 'number' ? 'number' : 'string');
        if (itemType !== 'string' && itemType !== 'number' && itemType !== 'integer') return `${where}: items.type must be string, number or integer`;
        if (!items.enum.every((item)=>itemType === 'string' ? typeof item === 'string' : typeof item === 'number' && Number.isFinite(item))) {
            return `${where}: every items.enum value must be a ${itemType}`;
        }
        field.items = {
            type: itemType,
            enum: [
                ...items.enum
            ]
        };
        const maxItems = finite('maxItems', true);
        if (typeof maxItems === 'string') return maxItems;
        if (maxItems !== undefined) field.maxItems = maxItems;
    }
    if (type === 'object') {
        const nested = normalizeProperties(raw, depth + 1, key);
        if (typeof nested === 'string') return nested;
        field.properties = nested;
    }
    if (raw.default !== undefined) {
        const checked = checkValue(field, raw.default);
        if (!checked.ok) return `${where}: default ${checked.error}`;
        field.default = checked.value;
    }
    return field;
}
function normalizeProperties(raw, depth, parent) {
    const where = parent ? `configSchema property "${parent}"` : 'configSchema';
    if (raw.type !== undefined && raw.type !== 'object') return `${where}: type must be "object"`;
    if (!isRecord(raw.properties) || Object.keys(raw.properties).length === 0) return `${where} needs at least one entry in properties`;
    const required = raw.required === undefined ? [] : raw.required;
    if (!Array.isArray(required) || !required.every((item)=>typeof item === 'string' && Object.prototype.hasOwnProperty.call(raw.properties, item))) {
        return `${where}: required must list names from properties`;
    }
    const fields = [];
    for (const [key, value] of Object.entries(raw.properties)){
        const field = normalizeField(key, value, required.includes(key), depth);
        if (typeof field === 'string') return field;
        fields.push(field);
    }
    return fields;
}
const countFields = (fields)=>fields.reduce((total, field)=>total + 1 + (field.properties ? countFields(field.properties) : 0), 0);
function validateAndNormalizeConfigSchema(raw) {
    if (raw === undefined || raw === null) return {
        valid: true,
        schema: null
    };
    if (!isRecord(raw)) return {
        valid: false,
        error: 'configSchema must be an object'
    };
    if (Buffer.byteLength(JSON.stringify(raw)) > CONFIG_SCHEMA_LIMITS.schemaBytes) {
        return {
            valid: false,
            error: `configSchema is larger than ${CONFIG_SCHEMA_LIMITS.schemaBytes / 1024} KiB`
        };
    }
    const title = optionalText(raw.title, 200);
    const description = optionalText(raw.description, 1000);
    if (title === false || description === false) return {
        valid: false,
        error: 'configSchema title and description must be short strings'
    };
    const fields = normalizeProperties(raw, 0, null);
    if (typeof fields === 'string') return {
        valid: false,
        error: fields
    };
    if (countFields(fields) > CONFIG_SCHEMA_LIMITS.fields) return {
        valid: false,
        error: `configSchema declares more than ${CONFIG_SCHEMA_LIMITS.fields} settings`
    };
    return {
        valid: true,
        schema: {
            title,
            description,
            fields
        }
    };
}
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const pass = (value)=>({
        ok: true,
        value
    });
const fail = (error)=>({
        ok: false,
        error
    });
function checkValue(field, value) {
    switch(field.type){
        case 'boolean':
            return typeof value === 'boolean' ? pass(value) : fail('must be true or false');
        case 'number':
        case 'integer':
            {
                if (typeof value !== 'number' || !Number.isFinite(value)) return fail('must be a number');
                if (field.type === 'integer' && !Number.isInteger(value)) return fail('must be a whole number');
                if (field.minimum !== undefined && value < field.minimum) return fail(`must be at least ${field.minimum}`);
                if (field.maximum !== undefined && value > field.maximum) return fail(`must be at most ${field.maximum}`);
                if (field.multipleOf !== undefined && Math.abs(value / field.multipleOf - Math.round(value / field.multipleOf)) > 1e-9) {
                    return fail(`must be a multiple of ${field.multipleOf}`);
                }
                if (field.enum && !field.enum.includes(value)) return fail('must be one of the listed values');
                return pass(value);
            }
        case 'string':
            {
                if (typeof value !== 'string') return fail('must be text');
                if (Buffer.byteLength(value) > CONFIG_SCHEMA_LIMITS.stringBytes) return fail(`must be at most ${CONFIG_SCHEMA_LIMITS.stringBytes / 1024} KiB`);
                if (field.enum && !field.enum.includes(value)) return fail('must be one of the listed values');
                if (field.minLength !== undefined && value.length < field.minLength) return fail(`must be at least ${field.minLength} characters`);
                if (field.maxLength !== undefined && value.length > field.maxLength) return fail(`must be at most ${field.maxLength} characters`);
                if (value !== '') {
                    if (field.pattern && !new RegExp(field.pattern, 'u').test(value)) return fail('does not have the expected format');
                    if (field.format === 'email' && !EMAIL_PATTERN.test(value)) return fail('must be an email address');
                    if (field.format === 'color' && !COLOR_PATTERN.test(value)) return fail('must be a color like #3366ff');
                    if (field.format === 'date' && !DATE_PATTERN.test(value)) return fail('must be a date (YYYY-MM-DD)');
                    if (field.format === 'uri') {
                        try {
                            new URL(value);
                        } catch  {
                            return fail('must be a URL');
                        }
                    }
                }
                return pass(value);
            }
        case 'array':
            {
                if (!Array.isArray(value)) return fail('must be a list');
                const allowed = field.items?.enum ?? [];
                if (!value.every((item)=>allowed.includes(item))) return fail('may only contain the listed values');
                const unique = [
                    ...new Set(value)
                ];
                if (field.maxItems !== undefined && unique.length > field.maxItems) return fail(`may hold at most ${field.maxItems} values`);
                return pass(unique);
            }
        case 'object':
            {
                if (!isRecord(value)) return fail('must be an object');
                const result = {};
                for (const [key, item] of Object.entries(value)){
                    const nested = field.properties?.find((candidate)=>candidate.key === key);
                    if (!nested) return fail(`has no setting "${key}"`);
                    if (item === null || item === undefined) continue;
                    const checked = checkValue(nested, item);
                    if (!checked.ok) return fail(`.${key} ${checked.error}`);
                    result[key] = checked.value;
                }
                return pass(result);
            }
        default:
            return fail('has an unsupported type');
    }
}
function validateConfigValues(schema, input, options = {}) {
    if (!isRecord(input)) return {
        valid: false,
        error: 'Settings must be an object',
        field: ''
    };
    const values = {};
    for (const [key, value] of Object.entries(input)){
        const field = schema.fields.find((candidate)=>candidate.key === key);
        if (!field) return {
            valid: false,
            error: `Unknown setting "${key}"`,
            field: key
        };
        if (value === null || value === undefined) {
            if (options.partial) values[key] = null;
            continue;
        }
        const checked = checkValue(field, value);
        if (!checked.ok) return {
            valid: false,
            error: `${field.title || key} ${checked.error}`,
            field: key
        };
        values[key] = checked.value;
    }
    if (!options.partial) {
        for (const field of schema.fields){
            if (field.required && values[field.key] === undefined && field.default === undefined) {
                return {
                    valid: false,
                    error: `${field.title || field.key} is required`,
                    field: field.key
                };
            }
        }
    }
    return {
        valid: true,
        values
    };
}
function effectiveConfigValues(schema, stored) {
    const result = {};
    for (const field of schema.fields){
        const value = stored[field.key];
        if (value !== undefined && value !== null) {
            const checked = checkValue(field, value);
            if (checked.ok) {
                result[field.key] = checked.value;
                continue;
            }
        }
        if (field.default !== undefined) result[field.key] = structuredClone(field.default);
    }
    return result;
}
const secretConfigKeys = (schema)=>schema ? schema.fields.filter((field)=>field.secret).map((field)=>field.key) : [];
const SERVICE_LIMITS = {
    provides: 16,
    dependencies: 16,
    defaultRequestBytes: 64 * 1024,
    maxRequestBytes: 1024 * 1024
};
const SERVICE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PLUGIN_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;
function validateAndNormalizeProvides(manifest) {
    const raw = manifest.provides;
    if (raw === undefined || raw === null) return {
        valid: true,
        provides: []
    };
    if (!Array.isArray(raw) || raw.length > SERVICE_LIMITS.provides) return {
        valid: false,
        error: `provides must be an array of at most ${SERVICE_LIMITS.provides} services`
    };
    const fallbackVersion = parseSemver(manifest.version) ? String(manifest.version) : '1.0.0';
    const provides = [];
    for (const entry of raw){
        const item = typeof entry === 'string' ? {
            name: entry
        } : entry;
        if (!isRecord(item) || typeof item.name !== 'string' || !SERVICE_NAME_PATTERN.test(item.name)) {
            return {
                valid: false,
                error: 'provides entries are service names (letters, digits, . _ -) or { name, version, server }'
            };
        }
        if (provides.some((service)=>service.name === item.name)) return {
            valid: false,
            error: `provides lists "${item.name}" twice`
        };
        if (item.version !== undefined && !parseSemver(item.version)) return {
            valid: false,
            error: `provides "${item.name}": version must be a semantic version`
        };
        if (item.server !== undefined && typeof item.server !== 'boolean') return {
            valid: false,
            error: `provides "${item.name}": server must be a boolean`
        };
        if (item.server === true && !manifest.server) return {
            valid: false,
            error: `provides "${item.name}": a backend service needs a server entry`
        };
        const description = optionalText(item.description, 500);
        if (description === false) return {
            valid: false,
            error: `provides "${item.name}": description must be a string of at most 500 characters`
        };
        let maxRequestBytes = SERVICE_LIMITS.defaultRequestBytes;
        if (item.maxRequestBytes !== undefined) {
            if (!Number.isInteger(item.maxRequestBytes) || item.maxRequestBytes < 1 || item.maxRequestBytes > SERVICE_LIMITS.maxRequestBytes) {
                return {
                    valid: false,
                    error: `provides "${item.name}": maxRequestBytes must be 1-${SERVICE_LIMITS.maxRequestBytes}`
                };
            }
            maxRequestBytes = item.maxRequestBytes;
        }
        provides.push({
            name: item.name,
            version: typeof item.version === 'string' ? item.version : fallbackVersion,
            description,
            server: item.server === true,
            maxRequestBytes
        });
    }
    return {
        valid: true,
        provides
    };
}
function validateAndNormalizeDependencies(manifest) {
    const raw = manifest.dependencies;
    if (raw === undefined || raw === null) return {
        valid: true,
        dependencies: {}
    };
    if (!isRecord(raw) || Object.keys(raw).length > SERVICE_LIMITS.dependencies) {
        return {
            valid: false,
            error: `dependencies must map at most ${SERVICE_LIMITS.dependencies} plugin names to version ranges`
        };
    }
    const dependencies = {};
    for (const [name, range] of Object.entries(raw)){
        if (!PLUGIN_NAME_PATTERN.test(name)) return {
            valid: false,
            error: `dependencies: "${name}" is not a plugin name`
        };
        if (name === manifest.name) return {
            valid: false,
            error: 'a plugin cannot depend on itself'
        };
        if (!isValidSemverRange(range)) return {
            valid: false,
            error: `dependencies "${name}": "${String(range)}" is not a version range`
        };
        dependencies[name] = range;
    }
    return {
        valid: true,
        dependencies
    };
}
function computeDependencyState(dependencies, installed) {
    return Object.entries(dependencies).map(([name, range])=>{
        const plugin = installed.find((candidate)=>candidate.name === name);
        if (!plugin) return {
            name,
            range,
            status: 'missing',
            installedVersion: null
        };
        const installedVersion = plugin.version ?? '0.0.0';
        if (!semverSatisfies(installedVersion, range)) return {
            name,
            range,
            status: 'version',
            installedVersion
        };
        if (plugin.enabled === false) return {
            name,
            range,
            status: 'disabled',
            installedVersion
        };
        return {
            name,
            range,
            status: 'ok',
            installedVersion
        };
    });
}

/** Adds configSchema / provides / dependencies problems to `errors` and `warnings` (claudeweb-plugin check). */
function validateEcosystem(manifest, errors, warnings) {
  const schema = validateAndNormalizeConfigSchema(manifest.configSchema);
  if (!schema.valid) errors.push(schema.error);
  const provides = validateAndNormalizeProvides(manifest);
  if (!provides.valid) errors.push(provides.error);
  const dependencies = validateAndNormalizeDependencies(manifest);
  if (!dependencies.valid) errors.push(dependencies.error);
  const usesPhaseD = (schema.valid && schema.schema) || (provides.valid && provides.provides.length > 0) || (dependencies.valid && Object.keys(dependencies.dependencies).length > 0);
  if (usesPhaseD && !(Number.isInteger(manifest.minPluginApi) && manifest.minPluginApi >= 3)) {
    warnings.push('configSchema, provides and dependencies need plugin API v3; set "minPluginApi": 3');
  }
}

module.exports = {
  parseSemver,
  compareSemver,
  isValidSemverRange,
  semverSatisfies,
  CONFIG_SCHEMA_LIMITS,
  validateAndNormalizeConfigSchema,
  validateConfigValues,
  effectiveConfigValues,
  secretConfigKeys,
  SERVICE_LIMITS,
  validateAndNormalizeProvides,
  validateAndNormalizeDependencies,
  computeDependencyState,
  validateEcosystem,
};
