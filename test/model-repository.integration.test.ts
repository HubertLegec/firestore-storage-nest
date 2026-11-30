import { type Firestore, Timestamp } from "@google-cloud/firestore";
import { Test } from "@nestjs/testing";
import {
  DEFAULT_DOCUMENT_TRANSFORMER,
  type IDocumentTransformer,
  type ModelDataOnly,
  type ModelMeta,
  Repository,
} from "firestore-storage-core";
import { TestFirestoreClearService, withMemoryStorage, FIRESTORE, ModelRepository } from "../src";
import type { UserModel } from "./fixtures/models";
import { PostsCollection, UsersCollection } from "./fixtures/paths";
import { PostModelRepository, UserModelRepository } from "./fixtures/repositories";
import { getTestFirestore } from "./helpers/firestore";

/** Default write conversion; reads `email` lower-cased, so its read conversion differs from the default one. */
const lowerCaseEmailTransformer: IDocumentTransformer<UserModel> = {
  ...(DEFAULT_DOCUMENT_TRANSFORMER as IDocumentTransformer<UserModel>),
  fromFirestoreToObject(data: ModelDataOnly<UserModel>, meta: ModelMeta<true>): UserModel {
    return { ...data, email: data.email.toLowerCase(), id: meta.id, _rawPath: meta.rawPath };
  },
};

@Repository({ path: UsersCollection, transformer: lowerCaseEmailTransformer })
class LowerCaseEmailUserModelRepository extends ModelRepository<UserModel, typeof UsersCollection> {}

describe("ModelRepository helpers", () => {
  let userModelRepository: UserModelRepository;
  let postModelRepository: PostModelRepository;
  let lowerCaseEmailUserModelRepository: LowerCaseEmailUserModelRepository;
  let clearService: TestFirestoreClearService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        withMemoryStorage({
          useFactory: () => getTestFirestore(),
        }),
      ],
    }).compile();

    const firestore = module.get<Firestore>(FIRESTORE);
    userModelRepository = new UserModelRepository(firestore);
    postModelRepository = new PostModelRepository(firestore);
    lowerCaseEmailUserModelRepository = new LowerCaseEmailUserModelRepository(firestore);
    clearService = module.get(TestFirestoreClearService);
  });

  beforeEach(async () => {
    await clearService.clear("users");
  });

  describe("withBatch", () => {
    it("commits operations added inside the callback", async () => {
      const userId = userModelRepository.generateId();

      await userModelRepository.withBatch((batch) => {
        const ref = userModelRepository.docRef({ userId });
        batch.set(ref, { name: "Batched", email: "batched@example.com" });
      });

      const saved = await userModelRepository.findById({ userId });
      expect(saved).toEqual(expect.objectContaining({ id: userId, name: "Batched", email: "batched@example.com" }));
    });

    it("supports async callbacks", async () => {
      const userId = userModelRepository.generateId();

      await userModelRepository.withBatch(async (batch) => {
        await Promise.resolve();
        batch.set(userModelRepository.docRef({ userId }), { name: "Async", email: "async@example.com" });
      });

      const saved = await userModelRepository.findById({ userId });
      expect(saved).toEqual(expect.objectContaining({ id: userId, name: "Async" }));
    });

    it("does not persist anything when the callback throws", async () => {
      const userId = userModelRepository.generateId();

      await expect(
        userModelRepository.withBatch(() => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");

      const found = await userModelRepository.findById({ userId });
      expect(found).toBeNull();
    });
  });

  describe("docRef / newDocRef", () => {
    it("docRef points at a specific document path", () => {
      const ref = userModelRepository.docRef({ userId: "abc123" });

      expect(ref.path).toBe(`${UsersCollection.collectionName}/abc123`);
    });

    it("newDocRef generates a unique id under the collection", () => {
      const first = userModelRepository.newDocRef();
      const second = userModelRepository.newDocRef();
      expect(first.id).not.toBe(second.id);
      expect(first.path.startsWith(`${UsersCollection.collectionName}/`)).toBe(true);
    });
  });

  describe("toStoredModel", () => {
    afterEach(async () => {
      await clearService.clear(`users/author/${PostsCollection.collectionName}`);
    });

    it.each([
      ["the default transformer", () => userModelRepository],
      ["a custom transformer", () => lowerCaseEmailUserModelRepository],
    ])("builds the model findById returns after the write, with %s", async (_name, repository) => {
      const userId = repository().generateId();
      const documentReference = repository().docRef({ userId });
      const data: ModelDataOnly<UserModel> = { name: "Stored", email: "Stored@Example.com" };

      await repository().withBatch((batch) => {
        batch.set(documentReference, data);
      });

      expect(repository().toStoredModel(data, documentReference)).toEqual(await repository().findById({ userId }));
    });

    it("carries the id and path of the document reference", () => {
      const documentReference = postModelRepository.newDocRef({ userId: "author" });

      const stored = postModelRepository.toStoredModel(
        { title: "Nested", body: "Body", publishedAt: new Date("2026-04-01T00:00:00.000Z") },
        documentReference,
      );

      expect(stored.id).toBe(documentReference.id);
      expect(stored._rawPath).toBe(`users/author/${PostsCollection.collectionName}/${documentReference.id}`);
    });

    it("keeps a written Date, where findById returns a Timestamp", async () => {
      const publishedAt = new Date("2026-04-01T00:00:00.000Z");
      const documentReference = postModelRepository.docRef({
        userId: "author",
        postId: postModelRepository.generateId(),
      });
      const data = { title: "Dated", body: "Body", publishedAt };

      await postModelRepository.withBatch((batch) => {
        batch.set(documentReference, data);
      });

      expect(postModelRepository.toStoredModel(data, documentReference).publishedAt).toBe(publishedAt);
      const found = await postModelRepository.findById({ userId: "author", postId: documentReference.id });
      expect(found?.publishedAt).toEqual(Timestamp.fromDate(publishedAt));
    });
  });
});
