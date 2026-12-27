import { unstable_rethrow } from 'next/navigation';

import type { Result } from '../app/(app)/actions';

/**
 * Run a server action from an open document.
 *
 * An action returns its refusals, but offline the request never leaves and the promise
 * rejects. Inside a transition that replaces the editor with the error page, in the one
 * moment this app promises that writing goes on.
 */
export async function reach<T>(action: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await action();
  } catch (error) {
    // A redirect also arrives as an error, and belongs to Next.
    unstable_rethrow(error);
    return {
      ok: false,
      message: 'This needs a connection, and there is none right now. You can keep writing.',
    };
  }
}
