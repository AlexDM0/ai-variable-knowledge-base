/** The answers more than one tab reads, fetched once for all of them and reloaded when any operation ends. */
import type { CorpusResponse }                                             from '../Contracts';
import { getCorpus }                                                       from './Api';
import { createSharedApiResource, useSharedApiResource, type ApiResource } from './UseApiResource';
import { subscribeToFinishedOperations }                                   from './UseOperation';

export const corpusPayloadResource = createSharedApiResource(getCorpus);

subscribeToFinishedOperations(() => corpusPayloadResource.reloadIfLoaded());

export function useCorpusPayload(): ApiResource<CorpusResponse> {
  return useSharedApiResource(corpusPayloadResource);
}
