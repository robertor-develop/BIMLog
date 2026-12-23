type Row = { id: number; projectId: number; capturedAt?: string; hasCapture?: boolean };
type Page = { success: true; streamedMetadata?: boolean; viewpoints: Row[]; nextBefore?: number | null; publishing?: { allowed?: boolean } };

// Never publish a prefix of an inventory. A failed page rejects the entire read.
export async function readInventory(projectId: number, read: (suffix: string) => Promise<unknown>) {
  let before = Infinity;
  const viewpoints: Row[] = [];
  let first: Page | undefined;
  for (;;) {
    const page = await read("?inventory=metadata" + (before === Infinity ? "&stream=1" : "&before=" + before)) as Page;
    if (page?.success !== true || !Array.isArray(page.viewpoints)) throw Error("Invalid Lens inventory");
    const legacy = page.nextBefore === undefined;
    if (legacy && !first && page.streamedMetadata !== true) {
      // Older servers sort by capture time, so IDs need not be descending.
      const ids = new Set<number>();
      for (const row of page.viewpoints) {
        if (!row || row.projectId !== projectId || !Number.isSafeInteger(row.id) || row.id <= 0 || ids.has(row.id))
          throw Error("Invalid Lens legacy identity");
        ids.add(row.id);
      }
      return page;
    }
    const stream = page.streamedMetadata === true;
    if (stream && (first || page.nextBefore !== null)) throw Error("Invalid Lens snapshot");
    if (legacy || (!stream && page.viewpoints.length > 100)) throw Error("Invalid Lens page");
    first ??= page;
    if (JSON.stringify(first.publishing) !== JSON.stringify(page.publishing)) throw Error("Lens permissions changed");
    for (const row of page.viewpoints) {
      if (row.projectId !== projectId || !Number.isSafeInteger(row.id) || row.id <= 0 || row.id >= before)
        throw Error("Invalid Lens page identity");
      before = row.id;
      viewpoints.push(row);
    }
    if (page.nextBefore === null) break;
    if (!page.viewpoints.length || page.nextBefore !== before) throw Error("Invalid Lens cursor");
  }
  viewpoints.sort((a,b) => Date.parse(b.capturedAt ?? "") - Date.parse(a.capturedAt ?? "") || b.id - a.id);
  return { ...first, viewpoints };
}
