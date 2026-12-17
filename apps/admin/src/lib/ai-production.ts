// ai-react supplies a development bridge unconditionally. Leave the factory
// unset in production so ChatClient uses its built-in no-op bridge.
export const createChatDevtoolsBridge = undefined;
export const createGenerationDevtoolsBridge = undefined;
export const createVideoDevtoolsBridge = undefined;
