import { BookmakerSecretsService } from './bookmaker-secrets.service';

describe('BookmakerSecretsService', () => {
  it('only gives the super admin fields: a hash or API address in the table is ignored', () => {
    const service = new BookmakerSecretsService({} as any, { get: () => undefined } as any);
    (service as any).cache = new Map([
      ['1XBET:CASHIER_PASS', 'pass'],
      ['1XBET:CASHDESK_ID', '77'],
      ['1XBET:HASH', 'old-hash'],
      ['1XBET:API_BASE_URL', 'https://old.example'],
    ]);

    expect(service.get('1xbet', 'CASHIER_PASS')).toBe('pass');
    expect(service.get('1XBET', 'CASHDESK_ID')).toBe('77');
    expect(service.get('1XBET', 'HASH')).toBeUndefined();
    expect(service.get('1XBET', 'API_BASE_URL')).toBeUndefined();
  });
});
