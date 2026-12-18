import type { Firestore } from "@google-cloud/firestore";
import { Test } from "@nestjs/testing";
import {
  FIRESTORE,
  isValidDocumentId,
  TestFirestoreClearService,
  TransactionProvider,
  withMemoryStorage,
} from "../src";
import {
  NoteEntityRepository,
  PostEntityRepository,
  UserEntityRepository,
  UserNoteEntityRepository,
} from "./fixtures/repositories";
import { getTestFirestore } from "./helpers/firestore";

interface ReadContext {
  readonly userRepository: UserEntityRepository;
  readonly postRepository: PostEntityRepository;
  readonly noteRepository: NoteEntityRepository;
  readonly userNoteRepository: UserNoteEntityRepository;
  readonly transactionProvider: TransactionProvider;
}

/** Reads `id` (under the parent `parentId` where the read takes one) and returns whatever it found. */
type Read = (context: ReadContext, id: string, parentId: string) => Promise<unknown[]>;

function found(value: unknown): unknown[] {
  return value === null ? [] : [value];
}

const USER_READS: [string, Read][] = [
  ["findById", async ({ userRepository }, id) => found(await userRepository.findById(id))],
  ["findAllById", ({ userRepository }, id) => userRepository.findAllById([id])],
  [
    "findByIdInTransaction",
    ({ userRepository, transactionProvider }, id) =>
      transactionProvider.withTransaction(async (transaction) =>
        found(await userRepository.findByIdInTransaction(transaction, id)),
      ),
  ],
];

const READS: [string, Read][] = [
  ...USER_READS,
  [
    "findByIdIncludingDeleted",
    async ({ noteRepository }, id) => found(await noteRepository.findByIdIncludingDeleted(id)),
  ],
  ["findAllByIdIncludingDeleted", ({ noteRepository }, id) => noteRepository.findAllByIdIncludingDeleted([id])],
];

const READS_UNDER_A_PARENT: [string, Read][] = [
  ["findById", async ({ postRepository }, id, parentId) => found(await postRepository.findById(id, parentId))],
  ["findAllById", ({ postRepository }, id, parentId) => postRepository.findAllById([id], parentId)],
  [
    "findByIdInTransaction",
    ({ postRepository, transactionProvider }, id, parentId) =>
      transactionProvider.withTransaction(async (transaction) =>
        found(await postRepository.findByIdInTransaction(transaction, id, parentId)),
      ),
  ],
  [
    "findByIdIncludingDeleted",
    async ({ userNoteRepository }, id, parentId) =>
      found(await userNoteRepository.findByIdIncludingDeleted(id, parentId)),
  ],
  [
    "findAllByIdIncludingDeleted",
    ({ userNoteRepository }, id, parentId) => userNoteRepository.findAllByIdIncludingDeleted([id], parentId),
  ],
];

/** Ids Firestore rejects on a read, each for a different rule. */
const INVALID_IDS = [
  "",
  "__proto__",
  "_____",
  ".",
  "..",
  "a/b",
  "x".repeat(1501),
  // 751 two-byte characters: 1502 bytes, though only 751 characters long.
  "ą".repeat(751),
];

describe("Reads by an id Firestore rejects", () => {
  let context: ReadContext;
  let clearService: TestFirestoreClearService;
  let userId: string;
  let postId: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        withMemoryStorage({
          useFactory: () => getTestFirestore(),
        }),
      ],
    }).compile();

    const firestore = module.get<Firestore>(FIRESTORE);
    context = {
      userRepository: new UserEntityRepository(firestore),
      postRepository: new PostEntityRepository(firestore),
      noteRepository: new NoteEntityRepository(firestore),
      userNoteRepository: new UserNoteEntityRepository(firestore),
      transactionProvider: module.get(TransactionProvider),
    };
    clearService = module.get(TestFirestoreClearService);
  });

  beforeEach(async () => {
    await clearService.clear("users");
    userId = context.userRepository.generateId();
    postId = context.postRepository.generateId();
    await context.userRepository.save({ id: userId, name: "Alice", email: "alice@example.com" });
    await context.postRepository.save(
      { id: postId, title: "Title", body: "Body", publishedAt: new Date("2025-01-15T10:00:00Z") },
      userId,
    );
  });

  afterEach(async () => {
    await clearService.clear(`users/${userId}/posts`);
  });

  describe.each(READS)("%s", (_name, read) => {
    it.each(INVALID_IDS)("finds nothing for the id %j", async (id) => {
      expect(await read(context, id, userId)).toEqual([]);
    });
  });

  it.each(USER_READS)("%s doesn't read a nested document through an id that holds its path", async (_name, read) => {
    expect(await read(context, `${userId}/posts/${postId}`, userId)).toEqual([]);
  });

  describe.each(READS_UNDER_A_PARENT)("%s under a parent", (_name, read) => {
    it.each(INVALID_IDS)("finds nothing for the parent id %j", async (parentId) => {
      expect(await read(context, postId, parentId)).toEqual([]);
    });
  });

  it("findAllById still returns the documents with valid ids next to an invalid one", async () => {
    const users = await context.userRepository.findAllById(["__proto__", userId, "a/b"]);

    expect(users).toEqual([expect.objectContaining({ id: userId, name: "Alice" })]);
  });

  describe("isValidDocumentId", () => {
    it.each`
      id                  | expected
      ${"abc"}            | ${true}
      ${"___"}            | ${true}
      ${"____"}           | ${true}
      ${"__a"}            | ${true}
      ${"a.b"}            | ${true}
      ${"..."}            | ${true}
      ${" "}              | ${true}
      ${"x".repeat(1500)} | ${true}
      ${"ą".repeat(750)}  | ${true}
      ${""}               | ${false}
      ${"__proto__"}      | ${false}
      ${"_____"}          | ${false}
      ${"__a\nb__"}       | ${false}
      ${"."}              | ${false}
      ${".."}             | ${false}
      ${"a/b"}            | ${false}
      ${"/"}              | ${false}
      ${"x".repeat(1501)} | ${false}
      ${"ą".repeat(751)}  | ${false}
    `("returns $expected for $id", ({ id, expected }: { id: string; expected: boolean }) => {
      expect(isValidDocumentId(id)).toBe(expected);
    });
  });
});
