import assert from 'node:assert/strict';
import { buildAnthropicMessageParams, filterAnthropicModelsByReleaseDate, LLMSettings, outputOptionsForTask } from './llm';

const settings: LLMSettings = {
  provider: 'anthropic',
  apiKey: '',
  apiKeys: {},
  baseUrl: '',
  maxConcurrency: 1,
  temperatureEnabled: false,
  temperatures: { domainManagement: 0, recordsScoring: 0, recordsComments: 0 },
  providerSettings: {},
  sequentialMode: true,
  loggingEnabled: false,
  artifactStripIntroBlocks: false,
  pdfRedactionTopCm: 0,
  aiEnabled: true,
  model: 'claude-sonnet-5',
  anthropicAdaptiveThinkingByModel: {
    'claude-sonnet-5': false,
    'claude-sonnet-5-5': true,
    'claude-opus-5-5': true,
    'claude-fable-5-1': true,
    'future-model': true,
  },
  anthropicEffort: 'medium',
  anthropicMaxTokens: 8192,
  outputThinkingLevel: 'medium',
  outputReasoningEffort: 'medium',
  anthropicOutputOptions: {
    domainManagement: {},
    activity: {
      model: 'claude-sonnet-5-5',
    },
    activityComprehensive: {
      model: 'claude-opus-5-5',
    },
    recordsScoring: {},
    recordsComments: {},
    subjectComprehensive: {
      model: 'claude-opus-5-5',
      maxTokens: 24576,
    },
  },
};

assert.deepEqual(outputOptionsForTask(settings, 'recordsScoring'), {
  model: 'claude-sonnet-5',
  effort: 'medium',
  maxTokens: 8192,
  thinkingLevel: 'medium',
  reasoningEffort: 'medium',
});
assert.deepEqual(outputOptionsForTask(settings, 'subjectComprehensive'), {
  model: 'claude-opus-5-5',
  effort: 'medium',
  maxTokens: 24576,
  thinkingLevel: 'medium',
  reasoningEffort: 'medium',
});
assert.equal(outputOptionsForTask(settings, 'activity').model, 'claude-sonnet-5-5');
assert.equal(outputOptionsForTask(settings, 'activityComprehensive').model, 'claude-opus-5-5');
const sonnet55Request = buildAnthropicMessageParams('test', {
  ...settings,
  model: 'claude-sonnet-5-5',
  anthropicEffort: 'max',
}, [], undefined, undefined, undefined, 'recordsScoring');
const summarizedThinking = { type: 'adaptive', display: 'summarized' };
assert.deepEqual(sonnet55Request.thinking, summarizedThinking);
assert.deepEqual(sonnet55Request.output_config, { effort: 'max' });

const sonnet5Request = buildAnthropicMessageParams('test', settings, [], undefined, undefined, undefined, 'recordsScoring');
assert.equal('thinking' in sonnet5Request, false);

const opus55Request = buildAnthropicMessageParams('test', {
  ...settings,
  model: 'claude-opus-5-5',
}, [], undefined, undefined, undefined, 'recordsScoring');
assert.deepEqual(opus55Request.thinking, summarizedThinking);

const fable51Request = buildAnthropicMessageParams('test', {
  ...settings,
  model: 'claude-fable-5-1',
}, [], undefined, undefined, undefined, 'recordsScoring');
assert.deepEqual(fable51Request.thinking, summarizedThinking);
assert.deepEqual(buildAnthropicMessageParams('test', { ...settings, model: 'claude-haiku-4-5' }, [], undefined, undefined, undefined, 'activity').thinking, summarizedThinking);
assert.equal('thinking' in buildAnthropicMessageParams('test', { ...settings, model: 'claude-haiku-4-5' }), false);
assert.equal('thinking' in buildAnthropicMessageParams('test', { ...settings, model: 'claude-sonnet-5-5', anthropicAdaptiveThinkingByModel: undefined }), false);
assert.deepEqual(buildAnthropicMessageParams('test', { ...settings, model: 'future-model' }).thinking, summarizedThinking);

assert.deepEqual(filterAnthropicModelsByReleaseDate([
  { id: 'old-model', created_at: '2026-08-31T23:59:59Z' },
  { id: 'claude-fable-5-1', created_at: '2026-09-01T00:00:00Z' },
  { id: 'claude-opus-5-5', created_at: '2026-09-22T00:00:00Z' },
  { id: 'claude-sonnet-5-5', created_at: '2026-09-28T00:00:00Z' },
  { id: 'future-model', created_at: '2026-10-01T00:00:00Z' },
]), ['claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'future-model']);
