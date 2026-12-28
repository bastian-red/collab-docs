import {
  SHARE_PARAM,
  can,
  documentDetailSchema,
  documentPath,
  folderSchema,
  idSchema,
} from '@docs/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { z } from 'zod';

import { Workspace } from '../../../../components/editor/workspace';
import { ApiError, apiFetch, query } from '../../../../lib/api';
import { documentMaxBytes, publicSyncUrl } from '../../../../lib/config';
import { requireUser } from '../../../../lib/session';

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Cached for the request, because the tab's title and the page both need it. */
const load = cache(async (id: string, raw: string | string[] | undefined) => {
  if (!idSchema.safeParse(id).success) notFound();
  const share = typeof raw === 'string' && /^[A-Za-z0-9_-]{16,128}$/u.test(raw) ? raw : null;
  const user = await requireUser(`${documentPath(id)}${query({ [SHARE_PARAM]: share })}`);
  try {
    const detail = await apiFetch(
      user,
      `/documents/${id}${query({ [SHARE_PARAM]: share })}`,
      documentDetailSchema,
    );
    return { detail, share, user };
  } catch (error) {
    if (error instanceof ApiError && (error.code === 'NOT_FOUND' || error.code === 'GONE'))
      notFound();
    throw error;
  }
});

export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const { detail } = await load((await params).id, (await searchParams)[SHARE_PARAM]);
  return { title: detail.title };
}

/**
 * The editor route: the server renders the shell, the title and the metadata line,
 * and the client island takes over the body once the socket connects.
 *
 * `NOT_FOUND` from the API renders the 404 page, and that is also what a caller
 * with no access gets: the API answers "no access" as 404 so a stranger cannot
 * tell a real document from a missing one (docs/SPECS.md 4.5), and this page must
 * not undo that by rendering something different for the two.
 *
 * The share token rides along unchanged to the API read and, inside the island, to
 * the socket URL; the role it grants is whatever the API says it grants, never what
 * the URL claims.
 */
export default async function DocumentPage({ params, searchParams }: PageProps) {
  const { detail, share, user } = await load((await params).id, (await searchParams)[SHARE_PARAM]);

  // Only its owner files a document, and into their own folders. Losing the list costs the
  // one control that uses it, not the page.
  const folders = can(detail.role, 'document.move')
    ? await apiFetch(user, '/folders', z.array(folderSchema)).catch(() => null)
    : null;

  return (
    <Workspace
      detail={detail}
      folders={folders}
      user={user}
      shareToken={share}
      syncUrl={publicSyncUrl}
      maxBytes={documentMaxBytes}
      permissions={{
        write: can(detail.role, 'document.write'),
        rename: can(detail.role, 'document.rename'),
        delete: can(detail.role, 'document.delete'),
        readVersions: can(detail.role, 'version.read'),
        createVersion: can(detail.role, 'version.create'),
        restoreVersion: can(detail.role, 'version.restore'),
        readMembers: can(detail.role, 'member.read'),
        writeMembers: can(detail.role, 'member.write'),
        readLinks: can(detail.role, 'link.read'),
        writeLinks: can(detail.role, 'link.write'),
        comment: can(detail.role, 'comment.create'),
        resolveComments: can(detail.role, 'comment.resolve'),
        deleteComments: can(detail.role, 'comment.delete'),
      }}
    />
  );
}
