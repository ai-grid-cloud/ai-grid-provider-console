import { useMemo } from 'react';
import { createConsoleTransport } from '../api/connect/transport';
import { useConsoleSession } from '../context/useConsoleSession';

/** Connect transport to OSAC Fulfillment (`/api/fulfillment`), not the AI Grid BFF. */
export const useFulfillmentTransport = () => {
  const { checkSession } = useConsoleSession();
  return useMemo(
    () => createConsoleTransport({ baseUrl: `${window.location.origin}/api/fulfillment`, checkSession }),
    [checkSession],
  );
};
