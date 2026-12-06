import { describe } from 'vitest';
import { MemoryStore } from '../src/engine/index.js';
import { storeContract } from './store-contract.js';

describe('MemoryStore', () => {
  storeContract(async () => new MemoryStore());
});
