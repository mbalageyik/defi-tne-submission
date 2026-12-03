/**
 * A small argv parser for the tne-node CLI (no dependencies): `--name value`, `--name=value`,
 * boolean `--flag`, positionals, and `--` to end options. Each command declares its options, so an
 * unknown or missing option is an error that names the command's options.
 */

export interface OptionSpec {
  readonly name: string;
  /** 'boolean' options take no value. */
  readonly type: 'string' | 'boolean';
  readonly required?: boolean;
  readonly description: string;
  /** Shown in help as `--name <valueName>`. */
  readonly valueName?: string;
}

export interface CommandSpec {
  readonly name: string;
  readonly summary: string;
  /** e.g. "deposit|withdraw <usd>". */
  readonly positionals?: string;
  /** Exact number of positionals (default 0). */
  readonly positionalCount?: number;
  readonly options: readonly OptionSpec[];
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export interface ParsedCommand {
  readonly command: CommandSpec;
  readonly positionals: readonly string[];
  readonly options: ReadonlyMap<string, string | true>;
  /** --help was given. */
  readonly help: boolean;
}

/**
 * Splits argv (without node and script) into the command and its arguments. A leading `--` is
 * dropped: `pnpm start -- serve …` passes it through.
 */
export function parseCommandLine(
  rawArgv: readonly string[],
  commands: readonly CommandSpec[],
  globals: readonly OptionSpec[],
): ParsedCommand | { readonly help: true; readonly command?: undefined } {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  const first = argv[0];
  if (first === undefined || first === '--help' || first === '-h' || first === 'help') return { help: true };
  const command = commands.find((c) => c.name === first);
  if (!command) throw new UsageError(`unknown command ${JSON.stringify(first)}; commands: ${commands.map((c) => c.name).join(', ')}`);
  const specs = new Map<string, OptionSpec>([...globals, ...command.options].map((o) => [o.name, o]));
  const options = new Map<string, string | true>();
  const positionals: string[] = [];
  let help = false;
  let onlyPositionals = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (onlyPositionals || !arg.startsWith('-') || arg === '-' || /^-\d/.test(arg)) {
      positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      onlyPositionals = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new UsageError(`unknown option ${arg} (options are written --name)`);
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq >= 0 ? eq : undefined);
    const spec = specs.get(name);
    if (!spec) throw new UsageError(`unknown option --${name} for ${command.name}; options: ${[...specs.keys()].map((n) => `--${n}`).join(', ')}`);
    if (options.has(name)) throw new UsageError(`--${name} given twice`);
    if (spec.type === 'boolean') {
      if (eq >= 0) throw new UsageError(`--${name} takes no value`);
      options.set(name, true);
      continue;
    }
    let value: string | undefined;
    if (eq >= 0) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      if (value === undefined || (value.startsWith('--') && value.length > 2)) throw new UsageError(`--${name} needs a value`);
      i++;
    }
    if (value === '') throw new UsageError(`--${name} needs a value`);
    options.set(name, value);
  }
  if (help) return { command, positionals, options, help };
  for (const spec of command.options) {
    if (spec.required && !options.has(spec.name)) throw new UsageError(`${command.name} needs --${spec.name}${spec.valueName ? ` <${spec.valueName}>` : ''}`);
  }
  const want = command.positionalCount ?? 0;
  if (positionals.length !== want) {
    throw new UsageError(
      want === 0
        ? `${command.name} takes no positional arguments (got ${positionals.join(' ')})`
        : `usage: tne-node ${command.name} ${command.positionals ?? ''}`.trim(),
    );
  }
  return { command, positionals, options, help };
}

/** A string option's value, or undefined. */
export function stringOption(parsed: ParsedCommand, name: string): string | undefined {
  const v = parsed.options.get(name);
  return typeof v === 'string' ? v : undefined;
}

/** A boolean flag. */
export const flag = (parsed: ParsedCommand, name: string): boolean => parsed.options.get(name) === true;

/** An integer option in [min, max]. */
export function intOption(parsed: ParsedCommand, name: string, min: number, max: number): number | undefined {
  const raw = stringOption(parsed, name);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) throw new UsageError(`--${name} must be a whole number, got ${JSON.stringify(raw)}`);
  const v = Number(raw);
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new UsageError(`--${name} must be between ${min} and ${max}, got ${raw}`);
  return v;
}

/** One of `values`. */
export function choiceOption<T extends string>(parsed: ParsedCommand, name: string, values: readonly T[]): T | undefined {
  const raw = stringOption(parsed, name);
  if (raw === undefined) return undefined;
  const v = raw.toLowerCase();
  const match = values.find((x) => x.toLowerCase() === v);
  if (!match) throw new UsageError(`--${name} must be one of ${values.join(', ')}, got ${JSON.stringify(raw)}`);
  return match;
}

/** Help text for the whole CLI or one command. */
export function helpText(commands: readonly CommandSpec[], globals: readonly OptionSpec[], command?: CommandSpec): string {
  const fmt = (o: OptionSpec): string =>
    `${`  --${o.name}${o.type === 'string' ? ` <${o.valueName ?? 'value'}>` : ''}`.padEnd(36)} ${o.description}${o.required ? ' (required)' : ''}`;
  if (command) {
    return [
      `tne-node ${command.name}${command.positionals ? ` ${command.positionals}` : ''}${command.options.length > 0 ? ' [options]' : ''}`,
      '',
      command.summary,
      ...(command.options.length > 0 ? ['', 'Options:', ...command.options.map(fmt)] : []),
      '',
      'Global options:',
      ...globals.map(fmt),
      '',
    ].join('\n');
  }
  return [
    'tne-node: Exchange of AI provider node agent',
    '',
    'Usage: tne-node <command> [options]',
    '',
    'Commands:',
    ...commands.map((c) => `  ${`${c.name}${c.positionals ? ` ${c.positionals}` : ''}`.padEnd(34)} ${c.summary}`),
    '',
    'Global options:',
    ...globals.map(fmt),
    '',
    'Run `tne-node <command> --help` for the options of a command.',
    '',
  ].join('\n');
}
