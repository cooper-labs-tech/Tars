// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field, FieldError, Input, Label, PasswordInput, Select, Textarea } from '../../src/components/ui';
import { SettingsRow } from '../../src/components/Settings/SettingsRow';
import { Toggle } from '../../src/components/Settings/Toggle';

/**
 * A field is named by the words above it (board 1 of the design review, pieces
 * 9, 10 and 11, "Bloque"). src/ held no htmlFor: a Label named nothing, a
 * settings row's words named nothing, and 24 of the 29 switches said "switch,
 * on" and not what they turn on. Written before the code, as the ways it can
 * fail:
 * 1. a Label in a Field names nothing: the field's accessible name is not the
 *    Label's words, and a click on the words does not put the caret in it;
 * 2. Input, Textarea, Select or PasswordInput is left out of it;
 * 3. two Fields on one page share an id, so one Label names the other field;
 * 4. a field that names itself (aria-label), or brings its own id or its own
 *    aria-describedby, loses what it brought;
 * 5. the error line is not tied to its field: no aria-invalid, no description;
 * 6. a Label outside a Field points at an id nothing carries;
 * 7. a settings row's words do not name the field or the select in it, or its
 *    description does not describe it;
 * 8. a switch says nothing but "switch": its label is not its name.
 */

describe('a Label in a Field', () => {
  it('names its input, and a click on the words puts the caret in it (1)', async () => {
    render(<Field><Label>Name</Label><Input placeholder="e.g. Builder" /></Field>);
    const input = screen.getByRole('textbox', { name: 'Name' });
    await userEvent.setup().click(screen.getByText('Name'));
    expect(document.activeElement).toBe(input);
  });

  it('names a textarea, a select and a secret the same way (2)', () => {
    render(
      <>
        <Field><Label>Prompt</Label><Textarea /></Field>
        <Field><Label>Shell</Label><Select><option>zsh</option></Select></Field>
        <Field><Label>API key</Label><PasswordInput /></Field>
      </>,
    );
    expect(screen.getByRole('textbox', { name: 'Prompt' }).tagName).toBe('TEXTAREA');
    expect(screen.getByRole('combobox', { name: 'Shell' }).tagName).toBe('SELECT');
    expect(screen.getByLabelText('API key').getAttribute('type')).toBe('password');
  });

  it('gives each Field its own ids (3)', () => {
    render(
      <>
        <Field><Label>Name</Label><Input /></Field>
        <Field><Label>Role</Label><Input /></Field>
      </>,
    );
    const name = screen.getByRole('textbox', { name: 'Name' });
    const role = screen.getByRole('textbox', { name: 'Role' });
    expect(name.id).not.toBe('');
    expect(name.id).not.toBe(role.id);
  });

  it('keeps the name, the id and the description a field brings (4)', () => {
    render(
      <>
        <p id="own-hint">Letters only.</p>
        <Field><Label>Name</Label><Input aria-label="Agent name" /></Field>
        <Field><Label>Branch</Label><Input id="branch-field" aria-describedby="own-hint" /></Field>
      </>,
    );
    expect(screen.getByRole('textbox', { name: 'Agent name' })).toBeTruthy();
    const branch = screen.getByRole('textbox', { name: 'Branch' });
    expect(branch.id).toBe('branch-field');
    expect(branch.getAttribute('aria-describedby')).toContain('own-hint');
  });

  it('ties the error line to its field (5)', () => {
    render(
      <Field>
        <Label>Schedule</Label>
        <Input error value="every day" readOnly />
        <FieldError>That is not a cron expression.</FieldError>
      </Field>,
    );
    const field = screen.getByRole('textbox', { name: 'Schedule' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Schedule', description: 'That is not a cron expression.' })).toBe(field);
  });

  it('says nothing invalid about a field without an error (5)', () => {
    render(<Field><Label>Schedule</Label><Input /><FieldError>never shown</FieldError></Field>);
    expect(screen.getByRole('textbox', { name: 'Schedule' }).getAttribute('aria-invalid')).toBeNull();
  });

  it('leaves a Label outside a Field pointing at nothing (6)', () => {
    render(<Label>What it sets</Label>);
    expect(screen.getByText('What it sets').getAttribute('for')).toBeNull();
  });
});

describe('a settings row', () => {
  it('names the field in it by its words, and describes it by its description (7)', () => {
    render(
      <SettingsRow
        label="Gateway address"
        description="Where Hermes listens."
        control={<Input width="control" placeholder="http://127.0.0.1:8642" />}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Gateway address', description: 'Where Hermes listens.' })).toBeTruthy();
  });

  it('names a select and a secret in it, and leaves alone a field that names itself (7)', () => {
    render(
      <>
        <SettingsRow label="Terminal shell" control={<Select width="control"><option>zsh</option></Select>} />
        <SettingsRow label="Bot token" control={<PasswordInput width="control" />} />
        <SettingsRow label="Model" control={<Input width="control" aria-label="Default model" />} />
      </>,
    );
    expect(screen.getByRole('combobox', { name: 'Terminal shell' })).toBeTruthy();
    expect(screen.getByLabelText('Bot token').getAttribute('type')).toBe('password');
    expect(screen.getByRole('textbox', { name: 'Default model' })).toBeTruthy();
  });
});

describe('a switch', () => {
  it('is named by its label in a settings row (8)', () => {
    render(<SettingsRow label="Check for updates" control={<Toggle label="Check for updates" enabled onChange={() => {}} />} />);
    const named = screen.getByRole('switch', { name: 'Check for updates' });
    expect(named.getAttribute('aria-checked')).toBe('true');
  });
});
