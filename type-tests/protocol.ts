import type { WorkflowRequest,MailboxState } from '../src/typed/mailbox-workflow.ts';
import { initialMailboxState } from '../src/typed/mailbox-workflow.ts';
const id='a'.repeat(64);
const accepted:WorkflowRequest={action:'accepted',deliveryId:id,acceptanceRef:'send-result'};
// @ts-expect-error send acceptance requires actual parent result reference
const noAcceptance:WorkflowRequest={action:'accepted',deliveryId:id};
// @ts-expect-error initial cursor cannot silently skip messages
const skipHistory:WorkflowRequest={action:'init',uidValidity:'777',afterUid:10};
// @ts-expect-error timeout is not definitive non-delivery evidence
const ambiguousRetry:WorkflowRequest={action:'not-sent',deliveryId:id,evidence:'timeout'};
const state:MailboxState=initialMailboxState();
// @ts-expect-error runtime account identity is a validated string, never a number
state.account=42;
// @ts-expect-error raw body cannot be persisted in state
state.body='private';
void [accepted,noAcceptance,skipHistory,ambiguousRetry,state];
