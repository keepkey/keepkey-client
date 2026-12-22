import { approvalStorage, requestStorage } from '@extension/storage';

// Closing a finished card only affects its request. Read the latest version
// because the broadcast result may reach storage before React sees its ID.
export async function archiveRequest(id: string) {
  const event = await requestStorage.getEventById(id);
  if (!event) return;
  if ((event.txid || event.txHash) && !(await approvalStorage.getEventById(id))) {
    const failed = event.status === 'failed' || event.status === 'confirmation_unknown';
    if (!(await approvalStorage.addEvent(failed ? event : { ...event, status: 'approval' }))) {
      throw new Error('Could not save request history');
    }
  }
  await requestStorage.removeEventById(id);
}
