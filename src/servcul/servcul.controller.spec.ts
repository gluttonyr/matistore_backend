import { BadRequestException } from '@nestjs/common';
import { BookmakerService } from '../bookmaker/bookmaker.service';
import { ServculService } from './servcul.service';
import { ServculController } from './servcul.controller';

describe('ServculController admin deposit', () => {
  const bookmaker = { code: '1XBET', nom: '1XBET' };
  let controller: ServculController;
  let servcul: {
    findPlayer: jest.Mock;
    addPlayerDeposit: jest.Mock;
  };
  let bookmakers: {
    requireActive: jest.Mock;
  };

  beforeEach(() => {
    servcul = {
      findPlayer: jest.fn(),
      addPlayerDeposit: jest.fn().mockResolvedValue({ success: true }),
    };
    bookmakers = { requireActive: jest.fn().mockResolvedValue(bookmaker) };
    controller = new ServculController(
      servcul as unknown as ServculService,
      bookmakers as unknown as BookmakerService,
    );
  });

  it('verifies the player and bookmaker before crediting the requested amount', async () => {
    servcul.findPlayer.mockResolvedValue({ userId: 1925248429 });

    const result = await controller.adminDeposit({
      bookmaker: '1XBET',
      accountId: '1925248429',
      amount: 1500,
    });

    expect(bookmakers.requireActive).toHaveBeenCalledWith('1XBET');
    expect(servcul.findPlayer).toHaveBeenCalledWith(1925248429, '1XBET');
    expect(servcul.addPlayerDeposit).toHaveBeenCalledWith(
      1925248429,
      { lng: 'ru', summa: 1500 },
      '1XBET',
    );
    expect(result.status).toBe(200);
  });

  it('does not credit an account that cannot be verified', async () => {
    servcul.findPlayer.mockResolvedValue(null);

    await expect(controller.adminDeposit({
      bookmaker: '1XBET',
      accountId: '1925248429',
      amount: 1500,
    })).rejects.toBeInstanceOf(BadRequestException);

    expect(servcul.addPlayerDeposit).not.toHaveBeenCalled();
  });
});
