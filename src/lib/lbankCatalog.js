'use strict';

/**
 * Supported deposit/withdraw networks per coin, aligned with the coins listed on
 * LBank (our liquidity/wallet provider). Only these networks are enabled on the
 * deposit and withdraw pages.
 */
const NETWORKS = {
  USDT: ['TRC20', 'ERC20', 'BEP20', 'SOL', 'TON'],
  USDC: ['ERC20', 'TRC20', 'BEP20', 'SOL'],
  BTC: ['Bitcoin'],
  ETH: ['ERC20'],
  TRX: ['TRC20'],
  DOGE: ['Dogecoin'],
  SOL: ['Solana'],
  BNB: ['BEP20'],
  ADA: ['Cardano'],
  XRP: ['XRP'],
  LTC: ['Litecoin'],
  SHIB: ['ERC20'],
  DOT: ['Polkadot'],
  AVAX: ['AVAX C-Chain'],
  LINK: ['ERC20'],
  BCH: ['Bitcoin Cash'],
  XLM: ['Stellar'],
  NEAR: ['NEAR'],
  ATOM: ['Cosmos'],
  UNI: ['ERC20'],
  APT: ['Aptos'],
  ARB: ['Arbitrum'],
  PEPE: ['ERC20'],
  WIF: ['Solana'],
  BONK: ['Solana'],
  FLOKI: ['ERC20', 'BEP20'],
  NOT: ['TON'],
  DOGS: ['TON'],
  HMSTR: ['TON'],
  MAJOR: ['TON'],
  SUI: ['SUI'],
  SEI: ['SEI'],
  TIA: ['Celestia'],
  IMX: ['Immutable X'],
  FIL: ['Filecoin'],
  SAND: ['ERC20'],
  MANA: ['ERC20'],
  AXS: ['ERC20'],
  ETC: ['Ethereum Classic'],
  ALGO: ['Algorand'],
  HBAR: ['Hedera'],
  ICP: ['ICP'],
  GRT: ['ERC20'],
  AAVE: ['ERC20'],
  WLD: ['ERC20'],
  JUP: ['Solana'],
  RENDER: ['Solana', 'ERC20'],
  POL: ['Polygon'],
  MATIC: ['Polygon'],
  TON: ['TON'],
  XMR: ['Monero'],
};

function networksOf(symbol) {
  return NETWORKS[String(symbol || '').toUpperCase()] || [];
}

module.exports = { NETWORKS, networksOf };
