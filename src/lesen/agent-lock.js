/**
 * Gemeinsame Sperre für Claude-Agenten (Einpflanzen, Traum): eine Promise-Kette,
 * jeder Lauf wartet auf den vorigen. Ein Fehler eines Laufs bricht die Kette nicht.
 */
export function createAgentLock() {
  let tail = Promise.resolve();
  return {
    run(fn) {
      const p = tail.then(() => fn());
      tail = p.catch(() => {});
      return p;
    },
  };
}
