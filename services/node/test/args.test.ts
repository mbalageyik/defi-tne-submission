import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { UsageError, choiceOption, flag, helpText, intOption, parseCommandLine, stringOption, type ParsedCommand } from '../src/args.js';
import { COMMANDS, GLOBAL_OPTIONS } from '../src/cli.js';

const parse = (...argv: string[]): ParsedCommand => {
  const r = parseCommandLine(argv, COMMANDS, GLOBAL_OPTIONS);
  assert.ok(r.command, 'expected a command');
  return r as ParsedCommand;
};

const usage = (argv: string[], message: RegExp): void => {
  assert.throws(() => parseCommandLine(argv, COMMANDS, GLOBAL_OPTIONS), (e: unknown) => e instanceof UsageError && message.test(e.message));
};

describe('argv parsing', () => {
  test('options as `--name value` and `--name=value`, flags and global options', () => {
    const p = parse('register', '--kind', 'local', '--region=EUW', '--name', 'Lisbon Homelab', '--model', 'llama3.1:8b', '--dev-account', '9');
    assert.equal(p.command.name, 'register');
    assert.deepEqual(
      ['kind', 'region', 'name', 'model', 'dev-account'].map((n) => stringOption(p, n)),
      ['local', 'EUW', 'Lisbon Homelab', 'llama3.1:8b', '9'],
    );
    assert.equal(stringOption(p, 'digest'), undefined);
    const s = parse('status', '--json');
    assert.equal(flag(s, 'json'), true);
    assert.equal(flag(parse('status'), 'json'), false);
  });

  test('positionals, negative numbers and `--`', () => {
    assert.deepEqual(parse('collateral', 'deposit', '100').positionals, ['deposit', '100']);
    assert.deepEqual(parse('collateral', 'withdraw', '-5').positionals, ['withdraw', '-5']);
    assert.deepEqual(parse('collateral', '--', 'deposit', '--odd').positionals, ['deposit', '--odd']);
  });

  test('a leading `--` (as `pnpm start -- serve …` passes it) is dropped', () => {
    const p = parse('--', 'serve', '--backend', 'mock');
    assert.equal(p.command.name, 'serve');
    assert.equal(stringOption(p, 'backend'), 'mock');
    assert.deepEqual(parseCommandLine(['--'], COMMANDS, GLOBAL_OPTIONS), { help: true });
    assert.deepEqual(parseCommandLine(['--', '--help'], COMMANDS, GLOBAL_OPTIONS), { help: true });
  });

  test('help: no command, --help, help, and per command', () => {
    for (const argv of [[], ['--help'], ['-h'], ['help']]) assert.deepEqual(parseCommandLine(argv, COMMANDS, GLOBAL_OPTIONS), { help: true });
    const p = parseCommandLine(['ask', '--help'], COMMANDS, GLOBAL_OPTIONS);
    assert.equal(p.help, true);
    assert.equal(p.command?.name, 'ask');
  });

  test('errors name the problem and the accepted values', () => {
    usage(['launch'], /unknown command "launch"; commands: init, register, collateral, ask, status, serve/);
    usage(['status', '--verbose'], /unknown option --verbose for status; options: --rpc/);
    usage(['status', '-v'], /unknown option -v/);
    usage(['ask', '--series', '1', '--lots', '2'], /ask needs --price <usd per M dTok>/);
    usage(['ask', '--series', '1', '--series', '2'], /--series given twice/);
    usage(['status', '--json=yes'], /--json takes no value/);
    usage(['ask', '--price'], /--price needs a value/);
    usage(['ask', '--price', '--lots', '1'], /--price needs a value/);
    usage(['ask', '--price='], /--price needs a value/);
    usage(['collateral', 'deposit'], /usage: tne-node collateral deposit\|withdraw <usd>/);
    usage(['status', 'extra'], /status takes no positional arguments/);
  });

  test('typed option values', () => {
    const p = parse('serve', '--max-concurrency', '8', '--backend', 'MOCK');
    assert.equal(intOption(p, 'max-concurrency', 1, 256), 8);
    assert.equal(choiceOption(p, 'backend', ['ollama', 'openai', 'mock'] as const), 'mock');
    assert.equal(intOption(p, 'tok-per-sec', 1, 10), undefined);
    assert.throws(() => intOption(parse('serve', '--max-concurrency', '1.5'), 'max-concurrency', 1, 256), /must be a whole number/);
    assert.throws(() => intOption(parse('serve', '--max-concurrency', '999'), 'max-concurrency', 1, 256), /between 1 and 256/);
    assert.throws(() => choiceOption(parse('serve', '--backend', 'tgi'), 'backend', ['ollama', 'openai', 'mock'] as const), /must be one of ollama, openai, mock/);
  });

  test('help text lists every command, its options and the required ones', () => {
    const all = helpText(COMMANDS, GLOBAL_OPTIONS);
    for (const c of COMMANDS) assert.match(all, new RegExp(`^  ${c.name}`, 'm'));
    assert.match(all, /Global options:/);
    const ask = helpText(COMMANDS, GLOBAL_OPTIONS, COMMANDS.find((c) => c.name === 'ask'));
    assert.match(ask, /^tne-node ask \[options\]/);
    assert.match(ask, /--price <usd per M dTok>\s+price, e\.g\. 2\.45 \(required\)/);
    assert.match(helpText(COMMANDS, GLOBAL_OPTIONS, COMMANDS.find((c) => c.name === 'collateral')), /^tne-node collateral deposit\|withdraw <usd>$/m);
  });
});
