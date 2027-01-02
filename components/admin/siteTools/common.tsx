'use client';

import { useId, useState, type ComponentType, type ReactNode } from 'react';
import Button from '@/components/Button';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import { Input, Textarea } from '@/components/Input';
import Select from '@/components/Select';
import ToggleSwitch from '@/components/ToggleSwitch';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import SectionHeading from '@/components/SectionHeading';
import { useConfirm } from '@/components/ConfirmDialog';
import { showToast } from '@/components/Toast';
import { apiErrorMessage } from '@/lib/api/errors';
import { FormProblem, type FieldSpec, type Values } from '@/lib/adminSiteTools/model';
import { AdminForm, FormActions, FormGrid } from '../AdminForm';
import { retryError } from '../queries';
import { canAccess, type AdminPanelProps } from '../registry';
import { useAdminMutation } from '../useAdminMutation';

export function protectedPanel(Content: ComponentType<AdminPanelProps>) {
  return function SiteToolPanel(props: AdminPanelProps) {
    if (!props.token || !canAccess('admin', props.role)) return <EmptyState size="pane" title="没有访问权限" />;
    return <Content key={props.token} {...props} />;
  };
}

/**
 * A site-tool read's loading and failure states.
 *
 * `title` is **required** and names what failed, because every panel used to print 设置加载失败: on
 * 频率与临时封禁 the content is 频率规则 and 临时封禁, on 访问统计 it is a visitor count, and on
 * 彩彩 AI two reads fail at once and drew two identical blocks with two identically-named 重试
 * buttons, so the operator could not tell which had failed. The Copy table's rule is one string per
 * condition, noun first.
 *
 * It renders the failure **and** the children, so a panel that keeps its own rows on a failed
 * refresh must not also pass the same error to a `tableError` — that is one failure drawn twice,
 * under two different nouns.
 */
export function ReadState({
  title,
  loading,
  error,
  retry,
  variant = 'form',
  children,
}: {
  title: string;
  loading: boolean;
  error?: string;
  retry?: () => void;
  variant?: 'form' | 'table';
  children?: ReactNode;
}) {
  return (
    <>
      {error && <ErrorRetry size="inline" {...retryError(title, error)} onRetry={retry} />}
      {loading ? (
        <PageLoadingIndicator
          size="pane"
          holdFooter
          delay={120}
          label={variant === 'table' ? '正在加载列表…' : '正在加载设置…'}
          className="min-h-60"
        />
      ) : (
        children
      )}
    </>
  );
}
export function fieldErrors(error: unknown): Record<string, string> {
  return error instanceof FormProblem ? error.fields : { form: apiErrorMessage(error) };
}
export interface EditorFields {
  values: Values;
  onChange: (next: Values) => void;
  errors: Record<string, string>;
  busy: boolean;
}

export function SettingsFields({
  fields,
  values,
  onChange,
  errors = {},
  busy = false,
  fieldActions = {},
}: {
  fields: FieldSpec[];
  values: Values;
  onChange: (next: Values) => void;
  errors?: Record<string, string>;
  busy?: boolean;
  fieldActions?: Record<string, ReactNode>;
}) {
  /* Full-width for multiline/toggle fields and for any trailing odd half-width field in a run so
     no single field sits alone in a 50% orphan column. */
  const fullSpan = fields.map((f) => ['textarea', 'ips', 'origins'].includes(f.kind ?? '') || f.kind === 'boolean');
  let run = 0;
  for (let i = 0; i < fields.length; i++) {
    if (fullSpan[i]) {
      if (run % 2 === 1) fullSpan[i - 1] = true;
      run = 0;
    } else {
      run += 1;
    }
  }
  if (run % 2 === 1) fullSpan[fields.length - 1] = true;

  return (
    <FormGrid>
      {fields.map((f, index) => {
        const value = values[f.key];
        const set = (v: string | boolean) => onChange({ ...values, [f.key]: v });
        const multiline = ['textarea', 'ips', 'origins'].includes(f.kind ?? '');
        const locked = busy || f.disabled === true;
        const stringValue = String(value ?? '');
        const count =
          multiline && f.key === 'system_prompt' && f.max
            ? { value: Array.from(stringValue).length, max: f.max }
            : undefined;
        return (
          <div key={f.key} className={fullSpan[index] ? '@lg/form:col-span-2 min-w-0' : 'min-w-0'}>
            {f.kind === 'boolean' ? (
              <ToggleSwitch
                layout="row"
                label={f.label}
                description={f.helper}
                checked={value === true}
                onChange={set}
                disabled={locked}
              />
            ) : f.options ? (
              <Select
                label={f.label}
                value={stringValue}
                options={f.options}
                onChange={set}
                disabled={locked}
                fieldWidth={fullSpan[index] ? 'medium' : 'full'}
                helper={f.helper}
                error={errors[f.key]}
              />
            ) : multiline ? (
              <Textarea
                label={f.label}
                value={stringValue}
                onChange={(e) => set(e.target.value)}
                readOnly={locked}
                rows={f.key === 'system_prompt' ? 7 : 4}
                className="resize-none"
                helper={f.helper}
                error={errors[f.key]}
                count={count}
                maxLength={count ? undefined : f.max}
              />
            ) : (
              <Input
                label={f.label}
                value={stringValue}
                onChange={(e) => set(e.target.value)}
                readOnly={locked}
                type={f.kind === 'password' ? 'password' : 'text'}
                inputMode={f.kind === 'number' ? 'numeric' : f.kind === 'url' ? 'url' : 'text'}
                autoComplete={f.kind === 'password' ? 'new-password' : 'off'}
                helper={f.helper}
                error={errors[f.key]}
                maxLength={f.kind === 'number' ? undefined : f.max}
              />
            )}
            {fieldActions[f.key] && <div className="mt-3 flex flex-wrap items-center gap-2">{fieldActions[f.key]}</div>}
          </div>
        );
      })}
    </FormGrid>
  );
}

export function ConfigEditor<R extends object = Record<string, unknown>>({
  title,
  token,
  initial,
  fields,
  validate,
  save,
  refresh,
  confirmation,
  extraFields,
  headerActions,
  children,
  saved = '已保存设置',
  readOnly = false,
}: {
  title: string;
  token: string;
  initial: Values;
  fields: FieldSpec[];
  validate: (v: Values) => unknown;
  save: (v: Values) => Promise<R>;
  refresh: (data: R, values: Values) => void;
  confirmation?: (v: Values) => string;
  extraFields?: (editor: EditorFields) => ReactNode;
  headerActions?: ReactNode;
  children?: ReactNode;
  saved?: string;
  /** Shown but not editable (a setting this role may read and not write). */
  readOnly?: boolean;
}) {
  const [draft, setDraft] = useState<{ values: Values; savedFrom?: Values } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const values = draft && (!draft.savedFrom || draft.savedFrom === initial) ? draft.values : initial;
  const mutation = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  /* The form is named by its heading, not by an `aria-label` restating it (G4-031). */
  const heading = useId();
  const editor: EditorFields = {
    values,
    busy: mutation.busy || readOnly,
    errors,
    onChange: (next) => {
      setDraft({ values: next });
      setErrors({});
    },
  };
  const submit = () => {
    if (mutation.isPending() || readOnly) return;
    try {
      validate(values);
    } catch (error) {
      setErrors(fieldErrors(error));
      return;
    }
    setErrors({});
    const snapshot = { ...values };
    const commit = () =>
      void mutation.run(
        () => save(snapshot),
        () => {
          const clean = { ...snapshot };
          for (const field of fields) {
            if (field.kind === 'password') clean[field.key] = '';
            if (field.key.endsWith('clear_key')) clean[field.key] = false;
          }
          setDraft({ values: clean, savedFrom: initial });
          showToast(saved, 'success');
        },
        `${title}保存失败`,
        { onCommitted: (data) => refresh(data, snapshot) },
      );
    if (confirmation) confirmThen(`确认保存${title}`, confirmation(snapshot), commit, { tone: 'filled' });
    else commit();
  };
  return (
    <>
      <AdminForm panel onSubmit={submit} aria-labelledby={heading}>
        <SectionHeading as="h3" id={heading} actions={headerActions}>
          {title}
        </SectionHeading>
        {children}
        <SettingsFields fields={fields} {...editor} />
        {extraFields?.(editor)}
        {errors.form && (
          <p role="alert" className="text-body-s text-error">
            {errors.form}
          </p>
        )}
        {!readOnly && (
          <FormActions>
            <Button
              type="submit"
              variant="filled"
              loading={mutation.busy}
            >{`保存${/^[A-Za-z]/.test(title) ? ' ' : ''}${title}`}</Button>
          </FormActions>
        )}
      </AdminForm>
      {confirmDialog}
    </>
  );
}
