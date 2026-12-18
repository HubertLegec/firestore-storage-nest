# firestore-storage-nest

A **NestJS module** for easy integration with [Firestore](https://cloud.google.com/firestore) in NestJS applications, built for use with [firestore-storage](https://www.npmjs.com/package/firestore-storage) v7. It provides a shared Firestore instance via dependency injection and, for tests, an **in-memory Firestore** so you can run tests without the Firebase Emulator.

Published on [npm](https://www.npmjs.com/package/firestore-storage-nest).

## Features

- **Production**: Register Firestore once with `forRootAsync` and inject it anywhere with `@Inject(FIRESTORE)`.
- **Testing**: Use `withMemoryStorage()` for an in-memory Firestore (powered by [@firebase-bridge/firestore-admin](https://www.npmjs.com/package/@firebase-bridge/firestore-admin), Apache-2.0). No emulator required.
- **Repository helpers**: `EntityRepository`, `ModelTransformer`, and path helpers (`pathToDocumentIds`, `pathToCollectionIds`) for building repositories on top of firestore-storage v7.

## Installation

```bash
pnpm add firestore-storage-nest firestore-storage firestore-storage-core @google-cloud/firestore
# or
npm i firestore-storage-nest firestore-storage firestore-storage-core @google-cloud/firestore
```

For tests using the built-in in-memory Firestore, also install the optional dependency:

```bash
pnpm add -D @firebase-bridge/firestore-admin
# or rely on the package’s optional dependency
```

**Peer dependencies:** `@nestjs/common` (≥10), `@google-cloud/firestore` (≥6), `firestore-storage` (≥7), `firestore-storage-core` (≥7).

## Production usage

Register the module with your Firestore instance (e.g. from `firebase-admin`):

```ts
import { Module } from "@nestjs/common";
import { FirestoreStorageNestModule, FIRESTORE } from "firestore-storage-nest";
import { getFirestore } from "firebase-admin/firestore";

@Module({
  imports: [
    {
      ...FirestoreStorageNestModule.forRootAsync({
        useFactory: () => getFirestore(),
      }),
      global: true,
    },
  ],
})
export class AppModule {}
```

Inject the Firestore instance where needed:

```ts
import { Inject, Injectable } from "@nestjs/common";
import { FIRESTORE } from "firestore-storage-nest";
import type { Firestore } from "@google-cloud/firestore";

@Injectable()
export class MyService {
  constructor(@Inject(FIRESTORE) private readonly firestore: Firestore) {}
}
```

## Testing with in-memory Firestore

Use the built-in in-memory Firestore so tests don’t need the Firebase Emulator:

```ts
import { Test } from "@nestjs/testing";
import {
  FirestoreStorageNestModule,
  TestFirestoreClearService,
} from "firestore-storage-nest";

const module = await Test.createTestingModule({
  imports: [FirestoreStorageNestModule.withMemoryStorage()],
  // ... your providers
}).compile();

// In beforeEach: clear collections between tests
const clearService = module.get(TestFirestoreClearService);
await clearService.clear("users");
await clearService.clear("posts");
```

For a custom in-memory instance, use:

```ts
FirestoreStorageNestModule.withMemoryStorage({
  useFactory: () => yourCustomFirestore,
})
```

`createMemoryFirestore()` from this package returns a real Firestore-compatible instance (from `@firebase-bridge/firestore-admin`).

### Running tests against the Firebase Emulator

To confirm compatibility with real Firestore, run the same test suite against the [Firestore emulator](https://firebase.google.com/docs/emulator_suite/connect_firestore):

1. Start the emulator: `firebase emulators:start --only firestore` (default port 8080). firebase-tools 16 and later need Java 25 or newer.
2. Run tests with the emulator: `FIRESTORE_EMULATOR_HOST=localhost:8080 pnpm test` (or `npm run test:emulator` if you add that script).

The package’s integration tests use a helper that switches to the emulator when `FIRESTORE_EMULATOR_HOST` is set, so the same tests run with in-memory Firestore by default and with the emulator when that env var is set.

## Repository helpers

### TransactionProvider

A cross-cutting service for orchestrating transactions across repositories or services. Inject it where you need atomic operations that span multiple documents or repositories.

```ts
import { Inject, Injectable } from "@nestjs/common";
import { TransactionProvider } from "firestore-storage-nest";

@Injectable()
export class MyService {
  constructor(private readonly transactionProvider: TransactionProvider) {}

  async transferFunds(fromUserId: string, toUserId: string, amount: number) {
    return this.transactionProvider.withTransaction(async (transaction) => {
      const fromRef = userCollection.doc(fromUserId);
      const toRef = userCollection.doc(toUserId);

      const fromSnap = await transaction.get(fromRef);
      const toSnap = await transaction.get(toRef);

      const fromBalance = (fromSnap.data()?.balance ?? 0) - amount;
      const toBalance = (toSnap.data()?.balance ?? 0) + amount;

      transaction.update(fromRef, { balance: fromBalance });
      transaction.update(toRef, { balance: toBalance });
      return { fromBalance, toBalance };
    });
  }
}
```

All reads must precede writes within the callback (standard Firestore rule). The transaction rolls back automatically if the callback throws.

### ModelRepository

Extend `ModelRepository<M, Path>` instead of upstream's `BaseRepository` to get batch and document reference helpers without exposing the underlying `Firestore` instance. For transactions, use [`TransactionProvider`](#transactionprovider).

#### `withBatch(work)`

Opens a `WriteBatch`, executes `work(batch)`, and commits on success. The batch lifecycle is owned by the method — callers only add operations. Firestore caps a batch at 500 operations.

```ts
await userRepo.withBatch((batch) => {
  batch.set(userRepo.docRef({ userId: "u1" }), { name: "Alice", email: "alice@example.com" });
  batch.set(userRepo.docRef({ userId: "u2" }), { name: "Bob",   email: "bob@example.com" });
});
```

#### `docRef(ids)` / `newDocRef(ids)`

Return a `DocumentReference` for an existing path or a new auto-generated path, respectively. Useful for building references to pass into batch or transaction operations.

```ts
const ref = userRepo.docRef({ userId: "abc" });        // /users/abc
const ref = userRepo.newDocRef();                      // /users/<generated-id>
```

#### `toStoredModel(data, documentReference)`

Builds the model as it reads back after `data` (the `data` half of `toFirestoreDocument(model)`) is written to `documentReference`, without reading it: the repository's transformer converts it the way `findById` converts a stored document, with the reference's `id` and path as `_rawPath`. A custom transformer passed to `@Repository` stays in effect. The result equals what `findById` returns after the write, except for the values Firestore converts on write, listed under [`saveInTransaction`](#findbyidintransactiontransaction-id-parentids--saveintransactiontransaction-value-parentids). `EntityRepository.saveInTransaction` uses it to return the saved entity, since a transaction can't read after it writes.

```ts
const { data } = userRepo.toFirestoreDocument(model);
const ref = userRepo.docRef({ userId: "abc" });
transaction.set(ref, data);
const stored = userRepo.toStoredModel(data, ref);     // { ...data, id: "abc", _rawPath: "users/abc" }
```

### EntityRepository

`EntityRepository<E, M>` is the abstract base for entity repositories. It maps between a domain entity `E` and a Firestore model `M` via a `ModelTransformer`, and delegates all storage to an inner `ModelRepository`.

Key methods: `save`, `saveInTransaction`, `bulkSave`, `bulkSaveAll`, `delete`, `bulkDelete`, `bulkDeleteAll`, `findById`, `findByIdInTransaction`, `findAllById`, `list`, `listAll`, `query`, `generateId`.

#### Reads by an invalid document id

`findById`, `findByIdInTransaction` and `findAllById` (and `SoftDeletableEntityRepository`'s `findByIdIncludingDeleted` / `findAllByIdIncludingDeleted`) treat an id that Firestore can't hold as a missing document. `findById` returns `null`, and `findAllById` leaves the id out and still returns the documents with valid ids, without reading anything for the invalid one. The same applies when a parent id is invalid. Firestore itself rejects such a read with an `INVALID_ARGUMENT` error, and an id containing `/` would be joined into the document path and read a different document. That matters when the id comes from a request, such as a route parameter:

```ts
// GET /packages/__proto__ or /packages/a%2Fb%2Fc: null, so the controller answers 404 instead of 500.
const pkg = await packageRepository.findById(request.params.packageId);
```

Writes and deletes are unchanged: saving an entity under an invalid id still throws.

#### `isValidDocumentId(id)`

Returns whether Firestore accepts `id` as a document id: not empty, at most 1,500 bytes in UTF-8, without a `/`, not `.` or `..`, and not of the form `__…__` with at least one character between the underscore pairs (Firestore reserves those; `____` is valid, `_____` is not). Use it to validate an id before you build a path or a `DocumentReference` yourself:

```ts
import { isValidDocumentId } from "@hubert.legec/firestore-storage-nest";

if (!isValidDocumentId(packageId)) {
  throw new NotFoundException(`Package ${packageId} not found`);
}
```

#### `findByIdInTransaction(transaction, id, ...parentIds)` / `saveInTransaction(transaction, value, ...parentIds)`

Entity-level reads and writes on a `Transaction` obtained from `TransactionProvider.withTransaction`.

- `findByIdInTransaction` reads the document through the transaction, so Firestore retries the transaction if the document changes before commit. Returns `null` when the document is missing or rejected by `modelCustomFilter`.
- `saveInTransaction` stages a full overwrite of the entity's document; it is persisted only when the transaction commits. It returns the entity as stored, like `save`. If the entity has no id, a new auto-id document is created and the returned entity carries the generated id.

A transaction can't read after it writes, so `saveInTransaction` returns the data it wrote, converted the way a read converts it (with `ModelRepository.toStoredModel`). The result equals what `findById` returns after the transaction commits, except for values Firestore converts on write:

| Written value | Returned by `saveInTransaction` | Returned by `save` and later reads |
|---------------|---------------------------------|-------------------------------------|
| `Date` (at any depth, including in nested objects and arrays) | the `Date` written | a Firestore `Timestamp` |
| `Uint8Array` | the `Uint8Array` written | a `Buffer` with the same bytes |
| `FieldValue` sentinel (`serverTimestamp()`, `increment()`, `arrayUnion()`, …) | the sentinel, unresolved | the resolved value |

Values Firestore stores as given (strings, numbers, booleans, `null`, arrays, plain objects, `Timestamp`, `GeoPoint`, `DocumentReference`, `Buffer`) come back equal. Values Firestore rejects (`undefined` without `ignoreUndefinedProperties`, class instances) make `saveInTransaction` throw before anything is staged. With `ignoreUndefinedProperties` on, a field set to `undefined` is left out of the document but kept, as `undefined`, in the returned entity's model. Your `ModelTransformer` sees the model as listed here, so one that converts `Timestamp` to `Date` in `fromModel` returns equal entities either way.

The entity is returned when the write is staged: if the transaction fails nothing was saved, and when Firestore retries the callback only the value from the attempt that commits counts.

All reads must precede writes within the transaction (standard Firestore rule). Both methods take trailing `parentIds` for nested collections, like `findById` and `save`.

```ts
const paidOrder = await transactionProvider.withTransaction(async (transaction) => {
  const order = await orderRepository.findByIdInTransaction(transaction, orderId);
  if (!order) {
    throw new Error(`Order ${orderId} not found`);
  }
  return orderRepository.saveInTransaction(transaction, order.markPaid());
});
```

### SoftDeletableEntityRepository

`SoftDeletableEntityRepository<E, M>` extends `EntityRepository<E, M>` for collections whose documents are flagged as deleted rather than removed. Its model must extend `SoftDeletableModel`, which adds an optional `deleted?: boolean` field. A document with no `deleted` field counts as active, so existing data needs no migration.

| Method | Behaviour |
|--------|-----------|
| `delete(id, ...parentIds)` | Sets `deleted: true` and leaves every other field as it is. A missing document is a no-op; nothing is created. |
| `bulkDelete(ids, ...parentIds)` / `bulkDeleteAll(items)` | Soft-delete in batched commits of 500. Never remove or create documents. |
| `hardDelete(id, ...parentIds)` | Removes the document for good, whether or not it is soft-deleted. A missing document is a no-op. |
| `bulkHardDelete(ids, ...parentIds)` / `bulkHardDeleteAll(items)` | Remove documents for good in batched commits of 500. Missing documents are skipped. |
| `findById`, `findAllById`, `list`, `query`, `findByIdInTransaction` | Inherited; leave deleted documents out. |
| `findByIdIncludingDeleted`, `findAllByIdIncludingDeleted`, `listIncludingDeleted`, `queryIncludingDeleted` | Same signatures as their filtered counterparts, but also return deleted documents. |

```ts
import { SoftDeletableEntityRepository, type SoftDeletableModel } from "@hubert.legec/firestore-storage-nest";

export interface ProductModel extends SoftDeletableModel {
  name: string;
}

@Injectable()
export class ProductRepository extends SoftDeletableEntityRepository<Product, ProductModel> {
  constructor(@Inject(FIRESTORE) firestore: Firestore) {
    super(new ProductModelRepository(firestore), new ProductTransformer());
  }
}

await productRepository.delete(productId);
await productRepository.findById(productId);                 // null
await productRepository.findByIdIncludingDeleted(productId); // the product, still stored with deleted: true

await productRepository.hardDelete(productId);
await productRepository.findByIdIncludingDeleted(productId); // null: the document is gone
```

Reach for `hardDelete` only when the data must really go, for example to honour an erasure request; `delete` is the default.

To filter on more than deletion, override `modelCustomFilter` and keep the soft-delete rule by combining with `super`:

```ts
protected override modelCustomFilter(model: ProductModel): boolean {
  return super.modelCustomFilter(model) && model.published;
}
```

Things to know:

- **Filtering happens in memory.** Deleted documents are read (and billed) and then dropped. A `where("deleted", "!=", true)` query can't do it in Firestore, because it also drops documents that have no `deleted` field.
- **Your transformer owns the entity's `deleted` flag.** The library reads and writes only the model's `deleted` field. `save` overwrites the whole document, so if `toModel` drops `deleted`, saving an entity loaded through an `…IncludingDeleted` read undeletes it. Map `deleted` both ways in the transformer when such entities can be saved.
- **Bulk soft deletes take ids of existing documents.** `bulkDelete` and `bulkDeleteAll` use `WriteBatch.update`, which fails when a document is missing: the whole 500-item chunk containing it is rejected and left unchanged (earlier chunks stay committed). The single `delete` treats a missing document as a no-op, and the hard-delete methods skip missing documents.

## API summary

| Export | Description |
|--------|-------------|
| `FIRESTORE` | Injection token for the Firestore instance |
| `FirestoreStorageNestModule` | Module with `forRootAsync(options)` and `withMemoryStorage(options?)` |
| `TestFirestoreClearService` | Service to clear collections in tests |
| `createMemoryFirestore()` | Returns an in-memory Firestore instance |
| `TransactionProvider` | Service for orchestrating transactions with `withTransaction<T>(work)` |
| `ModelRepository<M, Path>` | Base repository with `withBatch`, `docRef`, `newDocRef`, `toStoredModel` |
| `EntityRepository<E, M>` | Abstract entity repository with full CRUD (`save`, `delete`, `findById`, `list`, etc.) and transactional `findByIdInTransaction` / `saveInTransaction` (returns the saved entity) |
| `SoftDeletableEntityRepository<E, M>` | `EntityRepository` whose deletes set `deleted: true` instead of removing documents; filtered reads hide deleted documents, `…IncludingDeleted` reads return them, and `hardDelete` / `bulkHardDelete` / `bulkHardDeleteAll` remove documents for good |
| `SoftDeletableModel` | Model interface with the optional `deleted?: boolean` flag used by `SoftDeletableEntityRepository` |
| `ModelTransformer<E, M>` | Interface for entity ↔ model conversion |
| `Id` | Type alias for entity id (`string`) |
| `isValidDocumentId(id)` | Whether Firestore accepts `id` as a document id; by-id reads treat an invalid id as a missing document |

## Development

From the repo:

- `pnpm test` – run tests (in-memory Firestore).
- `pnpm test:emulator` – run the same tests against the Firestore emulator (set `FIRESTORE_EMULATOR_HOST=localhost:8080`; start the emulator first).

The tests in `test/` demonstrate root and nested entity CRUD (create, update, fetch, list, delete) using `EntityRepository`, `withMemoryStorage`, and `TestFirestoreClearService`.

### Releasing

Releases are automated via GitHub Actions (`.github/workflows/release.yml`). To publish:

1. Set the version in `package.json` (e.g. `0.0.2`).
2. Commit, push to `main`, then create and push a tag matching that version: `git tag v0.0.2 && git push origin v0.0.2`.

The workflow will: publish the package to npm (using the version in `package.json`), create a GitHub Release from the tag with generated release notes, then bump the version on `main` (patch increment) and push the commit.

**Required:** Add an `NPM_TOKEN` repository secret (Settings → Secrets and variables → Actions). Use an npm [automation token](https://docs.npmjs.com/creating-and-viewing-access-tokens) or granular access token with “Publish packages” permission.

## License

MIT
