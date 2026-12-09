// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Dropdown, MenuPicker } from '../../src/components/ui';

/**
 * The arrows of a list are heard (board 1 of the design review, pieces 13 and
 * 14, Bloque): Up and Down moved a highlight while the focus stayed on the
 * trigger, and nothing told a screen reader which row Enter would take
 * (aria-activedescendant appeared nowhere in src/). The list now takes the
 * focus when it opens and names its highlighted row by aria-activedescendant,
 * as the collapsible listbox of the ARIA practices does. Written before the
 * code, as the ways it can fail:
 * 1. opening leaves the focus on an element that names no highlighted row;
 * 2. aria-activedescendant names no option, or not the one the highlight is
 *    on, after an arrow, Home, End or the pointer;
 * 3. two lists on one page give their rows the same ids;
 * 4. Enter picks another row than the one aria-activedescendant names;
 * 5. a pick or Escape leaves the focus on the page instead of the trigger;
 * 6. Tab leaves the list open behind it, or sends the focus to the top of the
 *    page instead of on from the trigger;
 * 7. a row that cannot be picked is not said to be unavailable;
 * 8. the filter of a long list is named only by its placeholder, or does not
 *    say which row the arrows are on while it holds the focus;
 * 9. the trigger stops being a button that says it opens a listbox and
 *    whether it is open (the specs and the screen reader both read that).
 */

beforeAll(() => {
  // jsdom lays nothing out: the list keeps its highlighted row in view.
  Element.prototype.scrollIntoView = vi.fn();
});

const PROJECTS = [
  { value: 'atlas', label: 'atlas-api' },
  { value: 'docs', label: 'docs-site' },
  { value: 'mobile', label: 'mobile-client', disabled: true },
  { value: 'web', label: 'web-app' },
];

/** The row the focused element names as highlighted. */
function highlighted(): HTMLElement | null {
  const id = document.activeElement?.getAttribute('aria-activedescendant');
  return id ? document.getElementById(id) : null;
}

describe('Dropdown', () => {
  const setup = (onChange = vi.fn(), extra: Partial<Parameters<typeof Dropdown>[0]> = {}) => {
    render(<><Dropdown ariaLabel="Project" value="docs" options={PROJECTS} onChange={onChange} {...extra} /><button type="button">After</button></>);
    return { onChange, trigger: screen.getByRole('button', { name: 'Project' }), user: userEvent.setup() };
  };

  it('keeps a trigger that says what it opens (9)', () => {
    const { trigger } = setup();
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('takes the focus into the list on open, on the current row (1, 2)', async () => {
    const { trigger, user } = setup();
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement?.getAttribute('role')).toBe('listbox');
    expect(highlighted()?.textContent).toContain('docs-site');
    expect(highlighted()?.getAttribute('role')).toBe('option');
  });

  it('opens from the keyboard into the list too (1)', async () => {
    const { trigger, user } = setup();
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement?.getAttribute('role')).toBe('listbox');
  });

  it('names the row the arrows, Home, End and the pointer reach, stepping over one that cannot be picked (2, 7)', async () => {
    const { trigger, user } = setup();
    await user.click(trigger);
    await user.keyboard('{ArrowDown}');
    expect(highlighted()?.textContent).toContain('web-app');
    await user.keyboard('{Home}');
    expect(highlighted()?.textContent).toContain('atlas-api');
    await user.keyboard('{End}');
    expect(highlighted()?.textContent).toContain('web-app');
    await user.hover(screen.getByRole('option', { name: /atlas-api/ }));
    expect(highlighted()?.textContent).toContain('atlas-api');
    expect(screen.getByRole('option', { name: /mobile-client/ }).getAttribute('aria-disabled')).toBe('true');
  });

  it('picks the row it names, and gives the focus back to the trigger (4, 5)', async () => {
    const { trigger, user, onChange } = setup();
    await user.click(trigger);
    await user.keyboard('{ArrowUp}');
    const named = highlighted()?.textContent;
    await user.keyboard('{Enter}');
    expect(named).toContain('atlas-api');
    expect(onChange).toHaveBeenCalledWith('atlas');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('gives the focus back to the trigger on Escape, with no change (5)', async () => {
    const { trigger, user, onChange } = setup();
    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on Tab and goes on from the trigger (6)', async () => {
    const { trigger, user } = setup();
    await user.click(trigger);
    await user.tab();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }));
  });

  it('cannot pick a row that cannot be picked (7)', async () => {
    const { trigger, user, onChange } = setup();
    await user.click(trigger);
    await user.click(screen.getByRole('option', { name: /mobile-client/ }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('gives each list its own row ids (3)', async () => {
    render(
      <>
        <Dropdown ariaLabel="First" value="atlas" options={PROJECTS} onChange={() => {}} />
        <Dropdown ariaLabel="Second" value="atlas" options={PROJECTS} onChange={() => {}} />
      </>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'First' }));
    const first = document.activeElement?.getAttribute('aria-activedescendant');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Second' }));
    const second = document.activeElement?.getAttribute('aria-activedescendant');
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
  });

  it('names its filter, and the filter names the row the arrows are on (8)', async () => {
    const { trigger, user } = setup(vi.fn(), { searchable: true, searchPlaceholder: 'filter 4 projects' });
    await user.click(trigger);
    const filter = screen.getByRole('combobox', { name: 'filter 4 projects' });
    await user.click(filter);
    await user.keyboard('web');
    expect(document.activeElement).toBe(filter);
    expect(highlighted()?.textContent).toContain('web-app');
    expect(filter.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
  });
});

describe('MenuPicker', () => {
  const OPTIONS = [{ value: 'a', label: 'Everyone' }, { value: 'b', label: 'Builder', disabled: true }, { value: 'c', label: 'Reviewer' }];
  const setup = () => {
    const onChange = vi.fn();
    render(<><MenuPicker ariaLabel="Who this message is for" value="a" options={OPTIONS} onChange={onChange} /><button type="button">After</button></>);
    return { onChange, trigger: screen.getByRole('button', { name: 'Who this message is for' }), user: userEvent.setup() };
  };

  it('takes the focus into the list and names the current choice (1, 2, 9)', async () => {
    const { trigger, user } = setup();
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    await user.click(trigger);
    expect(document.activeElement?.getAttribute('role')).toBe('listbox');
    expect(highlighted()?.textContent).toContain('Everyone');
  });

  it('names the row an arrow reaches, over one that cannot be picked, picks it, and gives the focus back (2, 4, 5, 7)', async () => {
    const { trigger, user, onChange } = setup();
    await user.click(trigger);
    await user.keyboard('{ArrowDown}');
    expect(highlighted()?.textContent).toContain('Reviewer');
    expect(screen.getByRole('option', { name: /Builder/ }).getAttribute('aria-disabled')).toBe('true');
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('c');
    expect(document.activeElement).toBe(trigger);
  });

  // Dropdown's twin. Its rows lost their native `disabled` (it took them out of the arrows' reach for a screen
  // reader), so commit's own check is all that stops a click on one (the Audit's S1 on #792).
  it('cannot pick a row that cannot be picked (7)', async () => {
    const { trigger, user, onChange } = setup();
    await user.click(trigger);
    await user.click(screen.getByRole('option', { name: /Builder/ }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('gives the focus back on Escape, and goes on from the trigger on Tab (5, 6)', async () => {
    const { trigger, user } = setup();
    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(trigger);
    await user.click(trigger);
    await user.tab();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }));
  });
});
