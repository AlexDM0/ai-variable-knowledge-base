/**
 * The Config tab: every key `vkb config set` accepts, and the embedding model. Keys are read once at
 * startup, so a change shows a notice, with Stop server beside it, for as long as the page lives.
 * Installing a model is the one network action in vkb, so it asks first; the page invents no download size.
 */
import {
  useEffect,
  useId,
  useState,
  type FormEvent
} from 'react';
import {
  EMBEDDING_MODEL_NAMES,
  type ConfigKeyView,
  type ConfigValue,
  type EmbeddingModelView
} from '../Contracts';
import { getConfig, setConfigKey, toApiError }                        from './Api';
import { ConfirmDialog }                                              from './ConfirmDialog';
import { formatBytes }                                                from './Format';
import { ErrorNotice, LoadingLine, SectionHeading }                   from './SharedComponents';
import { StopServerButton }                                           from './StopServer';
import { useApiResource }                                             from './UseApiResource';
import { OPERATION_DESCRIPTIONS, useOperation, useOperationFinished } from './UseOperation';

/** A list as the comma-separated text `vkb config set` takes. */
function valueAsText(value: ConfigValue): string {
  if (value === null) return '';
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

function describeValue(value: ConfigValue): string {
  if (value === null) return 'not set — the default applies';
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'an empty list';
  if (value === '') return 'empty';
  return String(value);
}

export function ConfigTab() {
  const config = useApiResource(getConfig, []);
  const operation = useOperation();
  const [keysNeedingRestart, setKeysNeedingRestart] = useState<string[]>([]);
  const [modelToInstall, setModelToInstall] = useState<EmbeddingModelView | null>(null);
  const [installFailure, setInstallFailure] = useState<string | null>(null);
  const settingsHeadingId = useId();
  const embeddingHeadingId = useId();

  useOperationFinished((finished) => {
    if (finished.name === 'embed-install') config.reload();
  });

  const runningOperation = operation.isRunning ? operation.state?.name ?? null : null;
  const busyReason = runningOperation ? `Waiting on ${OPERATION_DESCRIPTIONS[runningOperation]}: configuration cannot change while it runs.` : null;

  async function install(model: EmbeddingModelView): Promise<void> {
    setModelToInstall(null);
    setInstallFailure(null);
    try {
      await operation.startEmbedInstall(model.id);
    } catch (failure) {
      const error = toApiError(failure);
      if (!(error.status === 409 && error.runningOperation)) setInstallFailure(error.message);
    }
  }

  if (!config.data) {
    if (config.error) return <ErrorNotice error={config.error} onRetry={config.reload} />;
    return <LoadingLine label="Reading the configuration…" />;
  }
  const { embedding } = config.data;
  const installRunning = operation.state?.running === true && operation.state.name === 'embed-install';

  return (
    <div className="tab-stack config-tab">
      {keysNeedingRestart.length ? (
        <div className="notice notice-warn config-restart" role="status">
          <div className="notice-body">
            <p className="notice-title">Restart vkb open for {keysNeedingRestart.length === 1 ? 'this change' : 'these changes'} to take effect.</p>
            <p>
              {keysNeedingRestart.map((key, keyIndex) => (
                <span key={key}>{keyIndex ? ', ' : ''}<code>{key}</code></span>
              ))}
              {' '}
              {keysNeedingRestart.length === 1 ? 'is' : 'are'} saved in <code>.vkb/config.json</code>, but this server read its configuration once, when it started, and
              goes on using the old
              {keysNeedingRestart.length === 1 ? ' value' : ' values'} until it is stopped and <code>vkb open</code> is run again.
            </p>
          </div>
          <div className="notice-actions">
            <StopServerButton />
          </div>
        </div>
      ) : null}
      {config.error ? <ErrorNotice error={config.error} onRetry={config.reload} /> : null}

      <section aria-labelledby={settingsHeadingId}>
        <SectionHeading id={settingsHeadingId} title="Settings" detail=".vkb/config.json" />
        <p className="field-hint config-lead">Each key as <code>vkb config set</code> takes it. Sources are not here — they are the Sources tab&apos;s.</p>
        <ul className="config-list">
          {config.data.keys.map((keyView) => (
            <ConfigKeyRow
              key={keyView.key}
              keyView={keyView}
              busyReason={busyReason}
              onSaved={(savedKey, restartRequired) => {
                if (restartRequired) setKeysNeedingRestart((current) => (current.includes(savedKey) ? current : [...current, savedKey]));
                config.reload();
              }}
            />
          ))}
        </ul>
      </section>

      <section aria-labelledby={embeddingHeadingId}>
        <SectionHeading
          id={embeddingHeadingId}
          title="Embedding model"
          detail={embedding.configuredModel ? `configured: ${embedding.configuredModel}` : 'dense retrieval is off'}
        />
        <div className="panel config-embedding">
          <p className={embedding.toolFound ? 'tone-ok' : 'tone-warn'}>
            {embedding.toolFound ? '● llama-server is installed on this machine.' : '○ llama-server is not installed, so no model can run.'}
          </p>
          {!embedding.toolFound ? <p className="field-hint">To install it: <code>{embedding.toolInstallHint}</code></p> : null}
          {installFailure ? <p className="inline-error" role="alert">{installFailure}</p> : null}
          <div className="table-scroll">
            <table className="model-table">
              <thead>
                <tr>
                  <th scope="col">Model</th>
                  <th scope="col">On this machine</th>
                  <th scope="col">File</th>
                  <th scope="col">License</th>
                  <th scope="col"><span className="visually-hidden">Action</span></th>
                </tr>
              </thead>
              <tbody>
                {embedding.models.map((model) => (
                  <tr key={model.id}>
                    <th scope="row">
                      <code>{model.id}</code>
                      {model.configured ? <span className="badge config-configured">configured</span> : null}
                    </th>
                    <td>
                      {model.installedBytes !== null
                        ? <span className="tone-ok">installed · {formatBytes(model.installedBytes)}</span>
                        : <span className={model.configured ? 'tone-warn' : 'muted'}>not installed</span>}
                      {model.serverNote ? <span className="field-hint config-server-note">{model.serverNote}</span> : null}
                    </td>
                    <td><code className="path-code">{model.fileName}</code></td>
                    <td>{model.license}</td>
                    <td className="model-action">
                      {model.installedBytes !== null ? null : model.downloadable ? (
                        <button
                          type="button"
                          className={`button button-small${model.configured ? ' button-primary' : ''}`}
                          disabled={runningOperation !== null}
                          title={runningOperation ? `Waiting on ${OPERATION_DESCRIPTIONS[runningOperation]}.` : undefined}
                          onClick={() => setModelToInstall(model)}
                        >
                          {installRunning ? 'Installing…' : 'Install…'}
                        </button>
                      ) : (
                        <span className="field-hint" title="The model table could not verify a pinned download for it, and nothing may fetch it.">not downloadable</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="field-hint">
            An install shows its progress in the Operations panel. Choosing which model the corpus uses is the <code>embedding_model</code> setting above.
          </p>
        </div>
      </section>

      <ConfirmDialog
        open={modelToInstall !== null}
        title={modelToInstall ? `Download ${modelToInstall.id} from Hugging Face?` : ''}
        confirmLabel="Download"
        confirmDisabled={runningOperation !== null}
        onConfirm={() => {
          if (modelToInstall) void install(modelToInstall);
        }}
        onCancel={() => setModelToInstall(null)}
      >
        <p>
          This downloads <code>{modelToInstall?.fileName}</code> from Hugging Face, pinned to a revision, and keeps it only if its SHA-256 matches the one vkb records — a file
          that does not match is removed again.
        </p>
        <p>It is the only action in vkb that reaches the network. The model is stored on this machine, beside vkb&apos;s other per-machine files, and every corpus can use it.</p>
      </ConfirmDialog>
    </div>
  );
}

function ConfigKeyRow({ keyView, busyReason, onSaved }: { keyView: ConfigKeyView; busyReason: string | null; onSaved(key: string, restartRequired: boolean): void }) {
  const inputId = useId();
  const hintId = useId();
  const currentText = valueAsText(keyView.value);
  const [draft, setDraft] = useState(currentText);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ kind: 'saved' | 'failed'; message: string } | null>(null);

  // Compared as text, so a reload answering the same list does not throw away what is being typed.
  useEffect(() => {
    setDraft(currentText);
  }, [currentText]);

  const trimmedDraft = draft.trim();
  const unchanged = trimmedDraft === currentText.trim();
  const canSave = !saving && !unchanged && trimmedDraft !== '' && busyReason === null;

  async function save(formEvent: FormEvent<HTMLFormElement>): Promise<void> {
    formEvent.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setResult(null);
    try {
      const response = await setConfigKey({ key: keyView.key, value: trimmedDraft });
      setResult({ kind: 'saved', message: `Saved as ${describeValue(response.value)}.` });
      onSaved(response.key, response.restartRequired);
    } catch (failure) {
      setResult({ kind: 'failed', message: toApiError(failure).message });
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="config-row">
      <div className="config-key">
        <label htmlFor={inputId}><code>{keyView.key}</code></label>
        <span className="config-current">{describeValue(keyView.value)}</span>
      </div>
      <form
        className="config-edit"
        onSubmit={(formEvent) => {
          void save(formEvent);
        }}
      >
        <div className="config-edit-controls">
          {keyView.key === 'embedding_model' ? (
            <select id={inputId} className="select" aria-describedby={hintId} value={draft} onChange={(changeEvent) => setDraft(changeEvent.target.value)}>
              {['none', ...EMBEDDING_MODEL_NAMES].map((modelName) => <option key={modelName} value={modelName}>{modelName}</option>)}
              {draft && draft !== 'none' && !(EMBEDDING_MODEL_NAMES as readonly string[]).includes(draft) ? <option value={draft}>{draft}</option> : null}
            </select>
          ) : (
            <input
              id={inputId}
              className="text-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-describedby={hintId}
              inputMode={typeof keyView.value === 'number' ? 'numeric' : undefined}
              value={draft}
              onChange={(changeEvent) => setDraft(changeEvent.target.value)}
            />
          )}
          {/* `aria-disabled`, not `disabled`, so Save keeps focus; `save` refuses while `canSave` is false. */}
          <button
            type="submit"
            className="button"
            aria-disabled={!canSave || undefined}
            title={busyReason ?? (trimmedDraft === '' ? 'A value is needed: the page cannot clear a key.' : unchanged ? 'Nothing to save: this is the current value.' : undefined)}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
        <p id={hintId} className="field-hint">{keyView.constraint}</p>
        {result ? <p className={result.kind === 'saved' ? 'inline-status' : 'inline-error'} role={result.kind === 'saved' ? 'status' : 'alert'}>{result.message}</p> : null}
      </form>
    </li>
  );
}
