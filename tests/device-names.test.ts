import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpuLabel, gpuLabel, modelName } from '../src/deviceNames.ts'

test('Show reported variants and capacity, preserving the full model for inspection', () => {
  const xeon = 'Intel(R) Xeon(R) Gold 6430 CPU @ 2.10GHz'
  assert.equal(modelName('  ' + xeon + ' '), xeon)
  assert.equal(cpuLabel(xeon), 'Intel Xeon Gold 6430')
  assert.equal(cpuLabel('AMD EPYC 7763 64-Core Processor'), 'AMD EPYC 7763')
  assert.equal(cpuLabel('Cortex-A55 + Cortex-A76'), 'Cortex-A55 + Cortex-A76')
  assert.equal(gpuLabel('NVIDIA GeForce RTX 4090'), 'RTX 4090')
  assert.equal(gpuLabel('NVIDIA  A100-SXM4-80GB'), 'A100-SXM4-80GB')
  assert.equal(gpuLabel('Tesla V100-SXM2-32GB'), 'V100-SXM2-32GB')
  assert.equal(gpuLabel('Ascend 910B'), 'Ascend 910B')
})
test('Missing measurements, bare vendor names and invalid labels never supply a model', () => {
  for (const name of [
    null,
    undefined,
    '  ',
    'NVIDIA',
    'Ascend',
    'N/A',
    '[Not Supported]',
    'unknown',
    'CPU\nSerial',
    'A\u202e100',
  ]) {
    assert.equal(modelName(name), '')
    assert.equal(gpuLabel(name), '')
    assert.equal(cpuLabel(name), '')
  }
})
