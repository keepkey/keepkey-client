import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChakraProvider } from '@chakra-ui/react';
import RequestDetailsCard from '../../../../pages/side-panel/src/approval/other/RequestDetailsCard';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleTronRequest, resetTronState } from './tronHandler';
import { decodeTronTransaction } from './tronTransaction';

const mocks = vi.hoisted(() => ({ addEvent: vi.fn(), getAddressForNetwork: vi.fn(), getEventById: vi.fn() }));
vi.mock('@extension/storage', () => ({ requestStorage: mocks }));
vi.mock('../wallet', () => ({ ...mocks, getSdk: () => ({ getClient: () => ({ getApiKey: () => 'unit-test' }) }) }));
vi.mock('../signatureComplete', () => ({ signatureComplete: vi.fn() }));

// A plain TransferContract, with the same reference block and transaction as
// the JSON mirror. The fixture has no signature.
const owner = '410000000000000000000000000000000000000000';
const to = '410000000000000000000000000000000000000001';
const address = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const destination = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKLxmGkn';
const type_url = 'type.googleapis.com/protocol.TransferContract';
const contract = '5a65080112610a2d' + Buffer.from(type_url).toString('hex') + '12300a15' + owner + '1215' + to + '187b';
const raw_data_hex = '0a021234' + contract;
const raw_data = {
  ref_block_bytes: '1234',
  contract: [
    { type: 'TransferContract', parameter: { type_url, value: { owner_address: owner, to_address: to, amount: 123 } } },
  ],
};
const tx = { raw_data_hex, raw_data };
const approve = vi.fn();
const post = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  resetTronState();
  mocks.getAddressForNetwork.mockReturnValue(address);
  mocks.addEvent.mockResolvedValue(true);
  approve.mockResolvedValue({ success: true });
  post.mockResolvedValue(Response.json({ signature: 'test-signature' }));
  vi.stubGlobal('fetch', post);
  vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn().mockResolvedValue({}) } });
});
afterEach(() => vi.unstubAllGlobals());

describe.each(['tron_sign', 'signTransaction'])('%s approval', method => {
  const handle = (transaction: any) => handleTronRequest(method, [transaction], {}, '', null, approve);
  it('uses identical decoded values for the approval and Vault', async () => {
    const result = await handle(tx);
    const card = mocks.addEvent.mock.calls[0][0].unsignedTx;
    expect(card).toMatchObject({
      kind: 'trx-transfer',
      from: address,
      to: destination,
      rawDataHex: raw_data_hex,
      payment: { destination, amount: '123', decimals: 6 },
    });
    expect(JSON.parse(post.mock.calls[0][1].body)).toMatchObject({
      raw_tx: card.rawDataHex,
      to_address: card.payment.destination,
      amount: card.payment.amount,
    });
    const html = renderToStaticMarkup(
      createElement(
        ChakraProvider,
        {},
        createElement(RequestDetailsCard, { transaction: mocks.addEvent.mock.calls[0][0] }),
      ),
    );
    expect(html).toContain(address);
    expect(html).toContain(destination);
    expect(html).toContain('0.000123');
    expect(result.raw_data_hex).toBe(raw_data_hex);
    expect(result.signature).toEqual(['test-signature']);
  });
  it('accepts a matching visible-address mirror and txID', async () => {
    const visible = structuredClone(tx);
    Object.assign(visible.raw_data.contract[0].parameter.value, { owner_address: address, to_address: destination });
    const { txID } = decodeTronTransaction(tx);
    await expect(handle({ ...visible, visible: true, txID })).resolves.toHaveProperty('txID', txID);
  });
  it.each([
    [
      'amount',
      {
        ...raw_data,
        contract: [
          {
            ...raw_data.contract[0],
            parameter: { type_url, value: { owner_address: owner, to_address: to, amount: 124 } },
          },
        ],
      },
    ],
    ['ref_block_bytes', { ...raw_data, ref_block_bytes: '1235' }],
    ['contract count', { ...raw_data, contract: [] }],
  ])('refuses inconsistent mirror %s before approval', async (_, mirror) => {
    await expect(handle({ ...tx, raw_data: mirror })).rejects.toThrow(/does not match/);
    expect(approve).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
  it.each([
    { ...tx, txID: '00'.repeat(32) },
    { raw_data_hex: raw_data_hex + contract },
    { raw_data_hex: raw_data_hex.slice(0, -2) },
  ])('refuses invalid ID, duplicate contracts or malformed bytes', async invalid => {
    await expect(handle(invalid)).rejects.toThrow();
    expect(mocks.addEvent).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
  it('checks the owner even with no JSON mirror', async () => {
    mocks.getAddressForNetwork.mockReturnValue(destination);
    await expect(handle({ raw_data_hex })).rejects.toThrow(/owner/);
    expect(approve).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});

it('preserves all 256-bit token amount digits and decodes the recipient from ABI calldata', () => {
  const decoded = decodeTronTransaction({
    raw_data_hex:
      '5aae01081f12a9010a31747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e54726967676572536d617274436f6e747261637412740a1541000000000000000000000000000000000000000012154100000000000000000000000000000000000000022244a9059cbb00000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000de0b6b3a7640001',
  });
  expect(decoded).toMatchObject({
    kind: 'trc20-transfer',
    ownerAddress: address,
    toAddress: destination,
    amountRaw: '1000000000000000001',
  });
  expect(decoded.contractAddress).not.toBe(destination);
});
it('derives the target, selector and attached TRX for a generic contract call', () => {
  const decoded = decodeTronTransaction({
    raw_data_hex:
      '5a6f081f126b0a31747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e54726967676572536d617274436f6e747261637412360a154100000000000000000000000000000000000000001215410000000000000000000000000000000000000002187b220412345678',
  });
  expect(decoded).toMatchObject({
    kind: 'contract-call',
    ownerAddress: address,
    functionSelector: '12345678',
    amountRaw: '123',
    toAddress: decoded.contractAddress,
  });
});
