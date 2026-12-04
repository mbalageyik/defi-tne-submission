/**
 * Desk: a seeded commitment slice waiting for consent goes through consent and execution, both signed
 * by the simulated consent authority (a demo key the local node holds) and relayed by a connected
 * wallet, then settles and prints. The chain shows each transition.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SliceState } from '@tne/sdk';
import { Session, button, closeBrowser } from './lib/browser.js';
import { eventually, sliceStates } from './lib/stack.js';

after(closeBrowser);

const stateOf = async (id: bigint): Promise<number | undefined> => (await sliceStates()).get(id);
const reach = (id: bigint, state: number, what: string): Promise<true> =>
  eventually(`slice ${id} to reach ${what}`, async () => ((await stateOf(id)) === state ? true : undefined), 60_000);

describe('desk', () => {
  it('takes a slice from consent requested to printed with the simulated consent authority', async (t) => {
    const waiting = [...(await sliceStates())].find(([, s]) => s === SliceState.ConsentRequested);
    assert.ok(waiting, 'the seed leaves a slice waiting for consent');
    const [id] = waiting;
    t.diagnostic(`slice #${id}`);
    const session = await Session.open({ label: 'desk' });
    try {
      await session.step('open the slice as Ops, who relays', async () => {
        await session.go(`/desk/${id}`);
        await session.actAs('T&E Ops');
      });

      await session.step('consent', async () => {
        await button(session.page, 'Sign as the authority (simulated)').click();
        await button(session.page, 'Relay consent').click();
        await reach(id, SliceState.Consented, 'Consented');
      });

      await session.step('execution', async () => {
        await session.settle();
        await session.page.getByLabel(/Execution evidence/).fill('Assignment executed: transfer record E2E-0001 (test run)');
        await button(session.page, 'Sign as the authority (simulated)').click();
        await button(session.page, 'Relay execution').click();
        await reach(id, SliceState.Executed, 'Executed');
      });

      await session.step('settle and print', async () => {
        await session.settle();
        await button(session.page, /^Settle and print$/).click();
        await reach(id, SliceState.Printed, 'Printed');
        await session.settle();
        await session.page.getByText(/Printed/).first().waitFor({ state: 'visible', timeout: 15_000 });
      });
      assert.deepEqual(session.problems, [], 'console errors, uncaught exceptions or failed requests');
    } finally {
      await session.close();
    }
  });
});
