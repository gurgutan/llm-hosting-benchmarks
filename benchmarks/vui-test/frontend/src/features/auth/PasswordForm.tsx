import { useEffect, useId, useState, type FormEvent } from "react";

import { changePassword, PasswordChangeError } from "./sessionApi";
import { SettingsError, SettingsFormActions, SettingsHeader } from "./SettingsUi";
import "./settings.css";

const minLength = 12;
const maxLength = 256;
const fields = [
  { name: "current", label: "Текущий пароль", autocomplete: "current-password" },
  { name: "replacement", label: "Новый пароль", autocomplete: "new-password" },
  { name: "confirmation", label: "Повторите новый пароль", autocomplete: "new-password" },
] as const;

type PasswordFieldName = typeof fields[number]["name"];
type Passwords = Record<PasswordFieldName, string>;

function fieldError(name: PasswordFieldName, passwords: Passwords) {
  const value = passwords[name];
  if (!value) return name === "confirmation" ? "Повторите новый пароль." : "Введите пароль.";
  if (value.length > maxLength || (name !== "current" && value.length < minLength)) return "Введите от 12 до 256 символов.";
  if (name === "confirmation" && value !== passwords.replacement) return "Новые пароли не совпадают.";
  return "";
}

export function PasswordForm({ onClose }: { onClose: () => void }) {
  const [passwords, setPasswords] = useState<Passwords>({ current: "", replacement: "", confirmation: "" });
  const [errors, setErrors] = useState<Partial<Passwords>>({});
  const [focusField, setFocusField] = useState<PasswordFieldName | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const prefix = useId();

  useEffect(() => {
    if (!focusField) return;
    document.getElementById(`${prefix}-${focusField}`)?.focus();
    setFocusField(null);
  }, [focusField, prefix]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const invalid = fields.find(({ name }) => fieldError(name, passwords));
    setFormError("");
    if (invalid) {
      setErrors(Object.fromEntries(fields.map(({ name }) => [name, fieldError(name, passwords)])));
      setFocusField(invalid.name);
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      await changePassword(passwords.current, passwords.replacement);
    } catch (reason) {
      if (reason instanceof PasswordChangeError) {
        setPasswords((values) => ({ ...values, current: "" }));
        setErrors({ current: reason.message });
        setFocusField("current");
      } else if (!(reason instanceof DOMException && reason.name === "AbortError")) {
        setFormError("Не удалось изменить пароль. Повторите попытку.");
      }
    } finally {
      setBusy(false);
    }
  }

  return <main className="vui-settings password-settings">
    <SettingsHeader title="Изменить пароль" />
    <form className="password-form" aria-label="Смена локального пароля" onSubmit={(event) => void submit(event)} noValidate>
      <div className="password-form-fields">
        <p className="settings-muted">После смены пароля активные сеансы завершатся. Понадобится войти снова.</p>
        {fields.map((field) => <PasswordField key={field.name} {...field} id={`${prefix}-${field.name}`}
          value={passwords[field.name]} error={errors[field.name]} busy={busy}
          onChange={(value) => {
            setPasswords((current) => ({ ...current, [field.name]: value }));
            setErrors((current) => ({ ...current, [field.name]: undefined,
              ...(field.name === "replacement" ? { confirmation: undefined } : {}) }));
          }} />)}
        {formError && <SettingsError><p>{formError}</p></SettingsError>}
      </div>
      <SettingsFormActions onCancel={onClose} busy={busy} submit={busy ? "Сохраняем…" : "Изменить пароль"} />
    </form>
  </main>;
}

function PasswordField({ id, name, label, autocomplete, value, error, busy, onChange }: {
  id: string;
  name: PasswordFieldName;
  label: string;
  autocomplete: "current-password" | "new-password";
  value: string;
  error?: string;
  busy: boolean;
  onChange: (value: string) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => { if (busy) setRevealed(false); }, [busy]);
  const showHint = name === "replacement";
  const subject = name === "current" ? "текущий пароль" : name === "replacement" ? "новый пароль" : "подтверждение пароля";
  const description = [showHint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ");
  return <div className="password-field">
    <label htmlFor={id}>{label}</label>
    {showHint && <p className="settings-muted" id={`${id}-hint`}>От 12 до 256 символов.</p>}
    <div className="password-input-row">
      <input id={id} name={name} type={revealed && !busy ? "text" : "password"} autoComplete={autocomplete}
        required minLength={name === "current" ? undefined : minLength} maxLength={maxLength}
        spellCheck={false} autoCapitalize="none" disabled={busy} value={value}
        aria-invalid={error ? true : undefined} aria-describedby={description || undefined}
        onChange={(event) => onChange(event.target.value)} />
      <button type="button" className="settings-secondary" aria-controls={id} disabled={busy}
        aria-label={`${revealed ? "Скрыть" : "Показать"} ${subject}`}
        onClick={() => setRevealed(!revealed)}>{revealed ? "Скрыть" : "Показать"}</button>
    </div>
    {error && <p className="password-error" id={`${id}-error`}>{error}</p>}
  </div>;
}
