import { useEffect } from "react";
import { TagState, tagStore } from "../../state/store.tags";
import { shallow } from "zustand/shallow";
import { TagComponent } from "./Tag";
import { TagAddComponent } from "./TagAddComponent";
import { ContextState, contextStore } from "../../state/store.context";

const selector = (state: TagState ) => ({
    tags: state.tags,
    hydrate: state.hydrate,
});

const contextSelector = (state: ContextState) => ({
    currentOrg: state.currentOrg,
});

export const TagListComponent = () => {
    const { tags, hydrate } = tagStore(selector, shallow);
    const { currentOrg } = contextStore(contextSelector, shallow);
    useEffect(() => {
        hydrate(currentOrg?.id);
    }, [hydrate, currentOrg]);
    return (
        <div style={{ padding: 20, maxWidth: 720 }}>
            {tags.map((tag) => {
                return <TagComponent key={tag.id} tag={tag} />;
            })}
            <TagAddComponent key={"add"} />
        </div>
    );
};