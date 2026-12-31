export type EconErrorCode =
  | 'NegativeAmount'
  | 'ZeroAmount'
  | 'Overflow'
  | 'FeeExceedsAmount'
  | 'InsufficientFunds'
  | 'AccountFrozen'
  | 'CurrencyMismatch'
  | 'GuildMismatch'
  | 'UnbalancedBatch'
  | 'EmptyBatch'
  | 'InvalidAmount'
  | 'InvalidInput'
  | 'AlreadyClaimedToday'
  | 'VaultCapacityExceeded'
  | 'Overheated'
  | 'InsufficientStamina'
  | 'PermissionDenied';

export class EconError extends Error {
  public readonly code: EconErrorCode;

  public constructor(code: EconErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'EconError';
    this.code = code;
  }
}

export type StoreErrorCode =
  | 'AccountNotFound'
  | 'DuplicateIdempotencyKey'
  | 'DbError';

export class StoreError extends Error {
  public readonly code: StoreErrorCode;

  public constructor(code: StoreErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'StoreError';
    this.code = code;
  }
}
