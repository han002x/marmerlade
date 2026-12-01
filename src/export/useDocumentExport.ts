import { useState } from 'react';
import type { DocumentFormat } from './types';

export function useDocumentExport() {
  const [busy, setBusy] = useState<DocumentFormat | null>(null);
  const [error, setError] = useState('');
  async function run(format: DocumentFormat, target: Parameters<typeof import('./document').exportDocument>[0]) {
    if (busy) return;
    setError('');
    setBusy(format);
    try {
      const { exportDocument } = await import('./document');
      await exportDocument(target, format);
    } catch (error) {
      setError(`Couldn't export ${format.toUpperCase()}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  }
  return { busy, error, run };
}
