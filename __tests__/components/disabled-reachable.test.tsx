// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button, Chip, MenuPicker, SegmentedControl } from '../../src/components/ui';
import { Toggle } from '../../src/components/Settings/Toggle';

/**
 * A control that cannot act now is still found, and says why when its caller
 * knows (board 1 of the design review, "La raison d'un bouton grisé", Bloque:
 * the disabled attribute took 138 controls out of the Tab order and 114 gave no
 * reason). The visual place of the reason is the owner's to choose and is not
 * drawn here: the reason is read, not shown. Written before the code, as the
 * ways it can fail:
 * 1. a disabled control leaves the Tab order;
 * 2. it still acts: a click, Enter, Space, or Enter in a form's field submits
 *    the form through it;
 * 3. it does not say it is unavailable (no aria-disabled);
 * 4. the reason its caller gave is not its description, or it slips into its
 *    name, or it is shown on the page;
 * 5. a caller's own aria-describedby is dropped, or the tooltip a caller had in
 *    its title disappears;
 * 6. an enabled control changes: it says it is unavailable, or a click no
 *    longer reaches it;
 * 7. Chip, a segmented option, a switch or a picker's trigger is left out.
 */

describe('a disabled Button', () => {
  it('stays in the Tab order and says it is unavailable (1, 3)', async () => {
    render(<><Button>Before</Button><Button disabled>Start</Button></>);
    const user = userEvent.setup();
    await user.tab();
    await user.tab();
    const start = screen.getByRole('button', { name: 'Start' });
    expect(document.activeElement).toBe(start);
    expect(start.hasAttribute('disabled')).toBe(false);
    expect(start.getAttribute('aria-disabled')).toBe('true');
  });

  it('does not act on a click, Enter or Space (2)', async () => {
    const onClick = vi.fn();
    render(<Button disabled onClick={onClick}>Start</Button>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Start' }));
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('does not submit its form, from a click or from Enter in a field (2)', async () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <input aria-label="Key" />
        <Button type="submit" disabled>set</Button>
      </form>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'set' }));
    await user.type(screen.getByRole('textbox', { name: 'Key' }), 'abc{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('is described by its reason, which is neither its name nor on the page (4)', () => {
    render(<Button disabled reason="Add a project first.">Start</Button>);
    const start = screen.getByRole('button', { name: 'Start', description: 'Add a project first.' });
    expect(start.textContent).toBe('Start');
    // In the page for the screen reader to read, hidden from the eye.
    expect(screen.getByText('Add a project first.').closest('[hidden]')).not.toBeNull();
  });

  it('keeps the description its caller gave, and its reason as the tooltip (5)', () => {
    render(<><p id="hint">Needs a folder.</p><Button disabled reason="Add a project first." aria-describedby="hint">Start</Button></>);
    const start = screen.getByRole('button', { name: 'Start' });
    expect(start.getAttribute('aria-describedby')).toContain('hint');
    expect(start.getAttribute('title')).toBe('Add a project first.');
  });

  it('keeps a title its caller set over the reason (5)', () => {
    render(<Button disabled reason="Add a project first." title="Start the agent">Start</Button>);
    expect(screen.getByRole('button', { name: 'Start' }).getAttribute('title')).toBe('Start the agent');
  });
});

describe('an enabled Button', () => {
  it('acts, and says nothing of being unavailable, even with a reason in hand (6)', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick} reason="Add a project first.">Start</Button>);
    const start = screen.getByRole('button', { name: 'Start' });
    await userEvent.setup().click(start);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(start.getAttribute('aria-disabled')).toBeNull();
    expect(start.getAttribute('aria-describedby')).toBeNull();
  });
});

describe('the other pieces (7)', () => {
  it('a Chip stays reachable and inert', async () => {
    const onClick = vi.fn();
    render(<Chip disabled onClick={onClick}>Running (3)</Chip>);
    const chip = screen.getByRole('button', { name: 'Running (3)' });
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(chip);
    await user.click(chip);
    expect(onClick).not.toHaveBeenCalled();
    expect(chip.getAttribute('aria-disabled')).toBe('true');
  });

  it('a segmented option stays reachable, inert, and described by its reason', async () => {
    const onChange = vi.fn();
    render(
      <SegmentedControl
        ariaLabel="Theme"
        value="dark"
        onChange={onChange}
        options={[{ value: 'dark', label: 'Dark' }, { value: 'system', label: 'System', disabled: true, reason: 'Not on this system.' }]}
      />,
    );
    const system = screen.getByRole('radio', { name: 'System', description: 'Not on this system.' });
    expect(system.hasAttribute('disabled')).toBe(false);
    expect(system.getAttribute('aria-disabled')).toBe('true');
    await userEvent.setup().click(system);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a switch stays reachable and inert', async () => {
    const onChange = vi.fn();
    render(<Toggle label="Use Second" enabled={false} disabled onChange={onChange} />);
    const sw = screen.getByRole('switch', { name: 'Use Second' });
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(sw);
    await user.click(sw);
    await user.keyboard(' ');
    expect(onChange).not.toHaveBeenCalled();
    expect(sw.getAttribute('aria-disabled')).toBe('true');
  });

  it("a picker's trigger stays reachable and opens nothing", async () => {
    render(<MenuPicker ariaLabel="Who this message is for" value="a" disabled onChange={() => {}} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />);
    const trigger = screen.getByRole('button', { name: 'Who this message is for' });
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(trigger);
    await user.click(trigger);
    await user.keyboard('{ArrowDown}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
  });
});
