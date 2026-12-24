import { useEffect, useRef, useState } from 'react';
import type { KnowledgeNetwork } from '-/domain/knowledge-network';
import { createKnowledgeLayoutRequest, type KnowledgeLayoutPositions, type KnowledgeLayoutResponse } from './layoutWorkerProtocol';

export interface AntvKnowledgeLayoutState {
  status: 'ready' | 'calculating' | 'error';
  positions: KnowledgeLayoutPositions | null;
  topologyKey: string;
}

export function useAntvKnowledgeLayout(network: KnowledgeNetwork, topologyKey: string, layoutEpoch: number): AntvKnowledgeLayoutState {
  const networkRef = useRef(network);
  networkRef.current = network;
  const large = network.nodes.length > 120 || network.edges.length > 3000;
  const [state, setState] = useState<AntvKnowledgeLayoutState>(() => ({
    status: large ? 'calculating' : 'ready', positions: null, topologyKey,
  }));

  useEffect(() => {
    if (!large) {
      setState({ status: 'ready', positions: null, topologyKey });
      return undefined;
    }
    setState({ status: 'calculating', positions: null, topologyKey });
    let worker: Worker | null = null;
    let timeout: number | undefined;
    let disposed = false;
    const fail = () => {
      if (timeout !== undefined) window.clearTimeout(timeout);
      worker?.terminate();
      if (!disposed) setState({ status: 'error', positions: null, topologyKey });
    };
    try {
      worker = new Worker(new URL('./knowledgeLayout.worker.ts', import.meta.url), { type: 'module' });
      timeout = window.setTimeout(fail, 20000);
      worker.onmessage = (event: MessageEvent<KnowledgeLayoutResponse>) => {
        if (disposed) return;
        if (timeout !== undefined) window.clearTimeout(timeout);
        const positions = event.data.positions;
        setState(!event.data.error && positions
          ? { status: 'ready', positions, topologyKey }
          : { status: 'error', positions: null, topologyKey });
        worker?.terminate();
      };
      worker.onerror = fail;
      worker.postMessage(createKnowledgeLayoutRequest(networkRef.current));
    } catch {
      fail();
    }
    return () => {
      disposed = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
      worker?.terminate();
    };
  }, [topologyKey, layoutEpoch, large]);

  if (!large) return { status: 'ready', positions: null, topologyKey };
  return state.topologyKey === topologyKey ? state : { status: 'calculating', positions: null, topologyKey };
}
