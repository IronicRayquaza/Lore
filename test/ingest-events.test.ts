import { describe, expect, it } from 'vitest';
import {
  cloudIdFromInstallContext,
  containerAriOf,
  issueAri,
  jiraCommentAri,
  pageAri,
  parseSourceAri,
} from '../src/ingest/aris';
import { jobFromEvent } from '../src/ingest/events';

const CLOUD = 'cbb48034-255a-4bf5-82cc-3894a6de1a74';
const confluenceContext = { installContext: `ari:cloud:confluence::site/${CLOUD}` };
const jiraContext = { installContext: `ari:cloud:jira::site/${CLOUD}` };

describe('source ARIs', () => {
  it('round-trips page and Jira comment ARIs', () => {
    expect(parseSourceAri(pageAri(CLOUD, '3833859'))).toEqual({
      kind: 'confluence-page',
      cloudId: CLOUD,
      pageId: '3833859',
    });
    const comment = parseSourceAri(jiraCommentAri(CLOUD, 10001, 20002));
    expect(comment).toEqual({ kind: 'jira-comment', cloudId: CLOUD, issueId: '10001', commentId: '20002' });
    expect(containerAriOf(comment!)).toBe(issueAri(CLOUD, '10001'));
  });

  it('rejects ARIs it cannot fetch', () => {
    expect(parseSourceAri(issueAri(CLOUD, 1))).toBeNull();
    expect(parseSourceAri('ari:cloud:confluence:x:page/not-a-number')).toBeNull();
  });

  it('reads the cloud id from either product install context', () => {
    expect(cloudIdFromInstallContext(confluenceContext.installContext)).toBe(CLOUD);
    expect(cloudIdFromInstallContext(jiraContext.installContext)).toBe(CLOUD);
    expect(cloudIdFromInstallContext(undefined)).toBeNull();
  });
});

describe('jobFromEvent', () => {
  it('maps a Confluence page event with its version', () => {
    const event = { eventType: 'avi:confluence:updated:page', content: { id: '3833859', type: 'page', version: { number: 4 } } };
    expect(jobFromEvent(event, confluenceContext)).toEqual({ sourceAri: pageAri(CLOUD, '3833859'), version: 4 });
  });

  it('maps a Jira comment event; comments have no version', () => {
    const event = { eventType: 'avi:jira:commented:issue', issue: { id: '10001', key: 'LUMEN-1' }, comment: { id: '20002' } };
    expect(jobFromEvent(event, jiraContext)).toEqual({ sourceAri: jiraCommentAri(CLOUD, '10001', '20002'), version: null });
  });

  it('ignores blog posts, missing ids and unknown sites', () => {
    expect(jobFromEvent({ eventType: 'avi:confluence:created:page', content: { id: '1', type: 'blogpost' } }, confluenceContext)).toBeNull();
    expect(jobFromEvent({ eventType: 'avi:jira:commented:issue', issue: { id: '1' } }, jiraContext)).toBeNull();
    expect(jobFromEvent({ eventType: 'avi:confluence:created:page', content: { id: '1' } }, {})).toBeNull();
  });
});
