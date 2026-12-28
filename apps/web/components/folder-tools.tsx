'use client';

import { FOLDER_NAME_MAX, type Folder } from '@docs/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition, type FormEvent } from 'react';

import {
  createFolderAction,
  deleteFolderAction,
  moveDocumentAction,
  moveFolderAction,
  renameFolderAction,
  type Result,
} from '../app/(app)/actions';
import { reach } from '../lib/reach';

/** One write at a time, with what went wrong next to the field it was about. */
function useWrite() {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const run = <T,>(work: () => Promise<Result<T>>, done: (value: T) => void) => {
    setError(null);
    startTransition(async () => {
      const result = await reach(work);
      if (result.ok) done(result.value);
      else setError(result.message);
    });
  };
  return { error, pending, run, clear: () => setError(null) };
}

function field(event: FormEvent<HTMLFormElement>, name: string): string {
  event.preventDefault();
  const value = new FormData(event.currentTarget).get(name);
  return typeof value === 'string' ? value.trim() : '';
}

export function NewFolder({
  tops,
  inside,
}: {
  readonly tops: readonly Folder[];
  /** The top-level folder being looked at, offered as the place to put the new one. */
  readonly inside: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { error, pending, run, clear } = useWrite();
  const opener = useRef<HTMLButtonElement>(null);

  const close = () => {
    clear();
    setOpen(false);
    // The button is not there until the form is gone.
    requestAnimationFrame(() => opener.current?.focus());
  };

  if (!open) {
    return (
      <button
        ref={opener}
        type="button"
        className="button button-quiet"
        onClick={() => setOpen(true)}
      >
        New folder
      </button>
    );
  }
  return (
    <form
      className="folder-form"
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
      onSubmit={(event) => {
        const parent = new FormData(event.currentTarget).get('parentId');
        const name = field(event, 'name');
        run(
          () => createFolderAction(name, typeof parent === 'string' ? parent : ''),
          (folder) => {
            setOpen(false);
            router.push(`/?folder=${folder.id}`);
          },
        );
      }}
    >
      <label className="field">
        <span className="field-label">Folder name</span>
        <input className="field-input" name="name" maxLength={FOLDER_NAME_MAX} required autoFocus />
      </label>
      {tops.length > 0 ? (
        <label className="field">
          <span className="field-label">Inside</span>
          <select className="field-input" name="parentId" defaultValue={inside}>
            <option value="">Nothing, at the top</option>
            {tops.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="folder-form-actions">
        <button className="button button-primary" type="submit" disabled={pending}>
          Create folder
        </button>
        <button className="button button-quiet" type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Rename, move and delete, for the folder on screen. */
export function FolderActions({
  folder,
  folders,
}: {
  readonly folder: Folder;
  readonly folders: readonly Folder[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<'none' | 'name' | 'place'>('none');
  const { error, pending, run, clear } = useWrite();
  const group = useRef<HTMLDivElement>(null);
  const last = useRef<'none' | 'name' | 'place'>('none');

  // The form that had the focus is gone, so the button that opened it takes it back.
  useEffect(() => {
    if (editing === 'none' && last.current !== 'none') {
      group.current?.querySelector<HTMLButtonElement>(`[data-opens=${last.current}]`)?.focus();
    }
    last.current = editing;
  }, [editing]);

  const children = folders.filter((entry) => entry.parentId === folder.id);
  const places = folders.filter((entry) => entry.parentId === null && entry.id !== folder.id);
  const done = () => {
    setEditing('none');
    router.refresh();
  };
  const cancel = () => {
    clear();
    setEditing('none');
  };

  const remove = () => {
    const inside =
      children.length === 0
        ? ''
        : ` The ${children.length === 1 ? 'folder' : `${children.length} folders`} inside it will be deleted too.`;
    const sure = window.confirm(
      `Delete the folder “${folder.name}”?${inside} The documents are kept: you will find them under “Not in a folder”.`,
    );
    if (sure) {
      run(
        () => deleteFolderAction(folder.id),
        () => router.push('/?folder=root'),
      );
    }
  };

  const message =
    error === null ? null : (
      <p className="form-error" role="alert">
        {error}
      </p>
    );

  if (editing === 'none') {
    return (
      <div className="folder-actions" ref={group} role="group" aria-label={`Folder ${folder.name}`}>
        <button
          type="button"
          className="button button-quiet"
          data-opens="name"
          onClick={() => setEditing('name')}
        >
          Rename
        </button>
        {/* Two levels are all there is, so a folder that holds others has nowhere to go. */}
        {children.length === 0 && (places.length > 0 || folder.parentId !== null) ? (
          <button
            type="button"
            className="button button-quiet"
            data-opens="place"
            onClick={() => setEditing('place')}
          >
            Move
          </button>
        ) : null}
        <button
          type="button"
          className="button button-danger-quiet"
          disabled={pending}
          onClick={remove}
        >
          Delete folder
        </button>
        {message}
      </div>
    );
  }

  return (
    <form
      className="folder-actions"
      onKeyDown={(event) => {
        if (event.key === 'Escape') cancel();
      }}
      onSubmit={(event) => {
        if (editing === 'name') {
          const name = field(event, 'name');
          run(() => renameFolderAction(folder.id, name), done);
        } else {
          const parent = field(event, 'parentId');
          run(() => moveFolderAction(folder.id, parent), done);
        }
      }}
    >
      {editing === 'name' ? (
        <label className="field">
          <span className="field-label">New name</span>
          <input
            className="field-input"
            name="name"
            defaultValue={folder.name}
            maxLength={FOLDER_NAME_MAX}
            required
            autoFocus
          />
        </label>
      ) : (
        <label className="field">
          <span className="field-label">Move to</span>
          <select
            className="field-input"
            name="parentId"
            defaultValue={folder.parentId ?? ''}
            autoFocus
          >
            <option value="">The top</option>
            {places.map((place) => (
              <option key={place.id} value={place.id}>
                Inside {place.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button className="button button-primary" type="submit" disabled={pending}>
        {editing === 'name' ? 'Save name' : 'Move folder'}
      </button>
      <button className="button button-quiet" type="button" onClick={cancel}>
        Cancel
      </button>
      {message}
    </form>
  );
}

/** Where a document is kept. Its owner's own folders, because folders are not shared. */
export function FileDocument({
  documentId,
  folderId,
  folders,
}: {
  readonly documentId: string;
  readonly folderId: string | null;
  readonly folders: readonly Folder[];
}) {
  const router = useRouter();
  const [moved, setMoved] = useState<string | null>(null);
  const { error, pending, run } = useWrite();
  const tops = folders.filter((folder) => folder.parentId === null);

  return (
    <form
      className="file-document"
      onSubmit={(event) => {
        const next = field(event, 'folderId');
        setMoved(null);
        run(
          () => moveDocumentAction(documentId, next),
          (name) => {
            setMoved(name === null ? 'It is not in a folder now.' : `It is in ${name} now.`);
            router.refresh();
          },
        );
      }}
    >
      <label className="field">
        <span className="field-label">Folder</span>
        <select className="field-input" name="folderId" defaultValue={folderId ?? ''}>
          <option value="">Not in a folder</option>
          {tops.flatMap((top) => [
            <option key={top.id} value={top.id}>
              {top.name}
            </option>,
            ...folders
              .filter((folder) => folder.parentId === top.id)
              .map((child) => (
                <option key={child.id} value={child.id}>
                  {top.name} / {child.name}
                </option>
              )),
          ])}
        </select>
      </label>
      <button className="button button-quiet" type="submit" disabled={pending}>
        Move document
      </button>
      <p className="muted" role="status">
        {moved}
      </p>
      {error === null ? null : (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
