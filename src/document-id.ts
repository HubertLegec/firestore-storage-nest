// Firestore's limit on a document id, counted in UTF-8 bytes, not characters.
// https://firebase.google.com/docs/firestore/quotas#collections_documents_and_fields
const MAX_DOCUMENT_ID_BYTES = 1500;

// At least one character between the underscore pairs: Firestore accepts "____" but reserves "_____".
const RESERVED_DOCUMENT_ID = /^__.+__$/s;

/**
 * Whether Firestore accepts `id` as a document id: not empty, at most 1,500 bytes in UTF-8, without a `/`,
 * not `.` or `..`, and not of the form `__…__`, which Firestore reserves.
 *
 * Firestore rejects a read by any other id with an error rather than reporting a missing document, and joins an
 * id containing `/` into the document path, so such an id reads a different document.
 */
export function isValidDocumentId(id: string): boolean {
  return (
    id.length > 0 &&
    Buffer.byteLength(id, "utf8") <= MAX_DOCUMENT_ID_BYTES &&
    !id.includes("/") &&
    id !== "." &&
    id !== ".." &&
    !RESERVED_DOCUMENT_ID.test(id)
  );
}
