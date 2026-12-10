import { WorkerConfig } from "../../model.js";
import { anthropicModels, googleModels, groqModels, subscriptionModels, mockModels, openAIModels, openAIRealtimeModels } from "./ai_models.js";
import { AIService } from "./ai_service.js";
import { AnthropicAIService } from "./anthropic_service.js";
import { GoogleAIService } from "./google_service.js";
import { MockAIService } from "./mockai_service.js";
import { OpenAIRealtimeService } from "./openai_realtime_service.js";
import { OpenAIService } from "./openai_service.js";

import { SubscriptionService } from "./subscription_service.js";
import { HarnessSessionService } from "./harness_session_service.js";
import { Harness } from "../../../../coding_agent/model.js";

// Subscriptions whose CLI runs as a harness session on the worker's machine. The others answer turn by turn.
const subscriptionHarnesses: Partial<Record<keyof typeof subscriptionModels, Harness>> = {
    "subscription-anthropic": "claude",
    "subscription-openai": "codex",
};

export class AIServiceFactory {
    static create(config: WorkerConfig): AIService {
        const model = config.variables?.model;
        if (typeof model === "string" && Object.hasOwn(subscriptionModels, model)) {
            const harness = subscriptionHarnesses[model as keyof typeof subscriptionModels];
            if (harness) {
                return new HarnessSessionService(config, harness);
            }
            return new SubscriptionService(config, subscriptionModels[model as keyof typeof subscriptionModels]);
        }
        if (groqModels.includes(model as string)) {
            return new OpenAIService(config, "https://api.groq.com/openai/v1");
        }
        if (config.variables?.model && openAIModels.includes(config.variables.model as string)) {
            return new OpenAIService(config);
        } else if (config.variables?.model && openAIRealtimeModels.includes(config.variables.model as string)) {
            return new OpenAIRealtimeService(config);
        } else if (config.variables?.model && anthropicModels.includes(config.variables.model as string)) {
            return new AnthropicAIService(config);
        } else if (config.variables?.model && googleModels.includes(config.variables.model as string)) {
            return new GoogleAIService(config);
        } else if (config.variables?.model && mockModels.includes(config.variables.model as string)) {
            return new MockAIService();
        } else {
            throw new Error(`Unknown AI worker model: ${String(model)}`);
        }
    }
}

