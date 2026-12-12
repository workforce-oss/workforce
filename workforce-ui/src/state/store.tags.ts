import { WorkforceAPIClient } from "workforce-api-client";
import { Tag } from "workforce-core/model";
import { temporal } from "zundo";
import { create, StateCreator } from "zustand";

export type TagState = {
    message: string | undefined;
    error: string | undefined;
    tags: Tag[];
    addTag: (tag: Tag) => void;
    removeTag: (tag: Tag) => void;
    updateTag: (tag: Tag) => void;
    hydrate: (orgId: string) => void;
}

export const tagStore = create<TagState>()(
    temporal((set, get: () => TagState) => ({
        message: undefined,
        error: undefined,
        tags: [],
        addTag: (tag: Tag) => {
            WorkforceAPIClient.TagAPI
                .create(tag, { orgId: tag.orgId })
                .then((response: Tag | string[]) => {
                    if (Array.isArray(response)) {
                        set({
                            error: response.join("\n"),
                        });
                        return;
                    }
                    set({
                        tags: [...get().tags, tag],
                    });
                })
                .catch((e) => {
                    console.error(e);
                    set({
                        error: e.message,
                    });
                });
        },
        removeTag: (tag: Tag) => {
            WorkforceAPIClient.TagAPI
                .delete(tag.id, { orgId: tag.orgId })
                .then(() => {
                    console.log(`deleteTag() deleted tag ${tag.name}`);
                    set({
                        tags: get().tags.filter((s) => s.id !== tag.id),
                    });
                })
                .catch((e) => {
                    console.error(e);
                    set({
                        error: e.message,
                    });
                });
        },
        updateTag: (tag: Tag) => {
            WorkforceAPIClient.TagAPI
                .update(tag, tag.id, { orgId: tag.orgId })
                .then((response: Tag | string[]) => {
                    if (Array.isArray(response)) {
                        set({
                            error: response.join("\n"),
                        });
                        return;
                    }
                    set({
                        tags: get().tags.map((s) => (s.id === tag.id ? tag : s)),
                    });
                })
                .catch((e) => {
                    console.error(e);
                    set({
                        error: e.message,
                    });
                });
        },
        hydrate: (orgId: string) => {
            WorkforceAPIClient.TagAPI
                .list({
                    orgId,
                })
                .then((tags: Tag[]) => {
                    set({
                        tags: tags,
                    });
                })
                .catch((e) => {
                    console.error(e);
                    set({
                        error: e.message,
                    });
                });
        },
    })) as StateCreator<TagState, [], [never, unknown][]>
)