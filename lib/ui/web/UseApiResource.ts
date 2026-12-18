/**
 * What a route answers, in the one shape every tab renders. `useApiResource` belongs to one component;
 * `createSharedApiResource` is one answer several components read. Both keep the last good answer
 * during a reload and drop an answer that arrives after a newer request.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DependencyList
} from 'react';
import { toApiError, type ApiError } from './Api';

export interface ApiResource<Data> {
  data:    Data | null;
  error:   ApiError | null;
  loading: boolean;
  reload(): void;
}

export function useApiResource<Data>(load: () => Promise<Data>, dependencies: DependencyList): ApiResource<Data> {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadCount, setReloadCount] = useState(0);
  const latestLoad = useRef(load);
  latestLoad.current = load;

  useEffect(() => {
    let isCurrent = true;
    setLoading(true);
    latestLoad.current().then(
      (loaded) => {
        if (!isCurrent) return;
        setData(loaded);
        setError(null);
        setLoading(false);
      },
      (failure: unknown) => {
        if (!isCurrent) return;
        setError(toApiError(failure));
        setLoading(false);
      },
    );
    return () => {
      isCurrent = false;
    };
    // `load` is read through the ref so a new closure each render does not refetch.
  }, [...dependencies, reloadCount]);

  const reload = useCallback(() => setReloadCount((count) => count + 1), []);
  return {
    data, error, loading, reload 
  };
}

interface SharedResourceState<Data> {
  data:    Data | null;
  error:   ApiError | null;
  loading: boolean;
}

export interface SharedApiResource<Data> {
  current(): SharedResourceState<Data>;
  subscribe(listener: () => void): () => void;
  /** Loads once; later calls do nothing until `reload`. */
  ensureLoaded(): void;
  reload(): void;
  /** An unvisited tab's data is not fetched for it. */
  reloadIfLoaded(): void;
}

export function createSharedApiResource<Data>(load: () => Promise<Data>): SharedApiResource<Data> {
  let state: SharedResourceState<Data> = { data: null, error: null, loading: false };
  let requestCount = 0;
  let everRequested = false;
  const listeners = new Set<() => void>();

  function publish(changes: Partial<SharedResourceState<Data>>): void {
    state = { ...state, ...changes };
    for (const listener of listeners) listener();
  }

  function reload(): void {
    everRequested = true;
    requestCount += 1;
    const thisRequest = requestCount;
    publish({ loading: true });
    load().then(
      (loaded) => {
        if (thisRequest === requestCount) publish({ data: loaded, error: null, loading: false });
      },
      (failure: unknown) => {
        if (thisRequest === requestCount) publish({ error: toApiError(failure), loading: false });
      },
    );
  }

  return {
    current:   () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ensureLoaded: () => {
      if (!everRequested) reload();
    },
    reload,
    reloadIfLoaded: () => {
      if (everRequested) reload();
    },
  };
}

export function useSharedApiResource<Data>(resource: SharedApiResource<Data>): ApiResource<Data> {
  const state = useSyncExternalStore(resource.subscribe, resource.current);
  useEffect(() => {
    resource.ensureLoaded();
  }, [resource]);
  // Before the first request, loading rather than "no data".
  const loading = state.loading || (state.data === null && state.error === null);
  return {
    data: state.data, error: state.error, loading, reload: resource.reload
  };
}
