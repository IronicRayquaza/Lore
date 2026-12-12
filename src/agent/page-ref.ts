// Turns whatever names a Confluence page (an ARI, a link, a page id, or the
// page the person has open) into the page's ARI.
import { cloudIdFromInstallContext, pageAri, parseSourceAri } from '../ingest/aris';

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** The page open next to the Rovo chat, if any. */
function openPageId(payload: unknown): string | null {
  const context = asRecord(asRecord(payload)['context']);
  const confluence = asRecord(context['confluence']);
  const id = confluence['contentId'] ?? context['contentId'];
  return /^\d+$/.test(String(id ?? '')) ? String(id) : null;
}

export function pageAriFrom(payload: unknown, forgeContext: unknown): string | null {
  const given = String(asRecord(payload)['page'] ?? '').trim();
  if (parseSourceAri(given)?.kind === 'confluence-page') return given;

  const id = given
    ? (/^(\d+)$/.exec(given)?.[1] ??
      /\/pages\/(?:edit-v2\/)?(\d+)/.exec(given)?.[1] ??
      /[?&]pageId=(\d+)/.exec(given)?.[1])
    : openPageId(payload);
  if (!id) return null;

  const inner = asRecord(asRecord(payload)['context']);
  const cloudId =
    cloudIdFromInstallContext(asRecord(forgeContext)['installContext']) ?? inner['cloudId'];
  return typeof cloudId === 'string' && cloudId ? pageAri(cloudId, id) : null;
}
