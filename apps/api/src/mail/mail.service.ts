import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Language } from '@prisma/client';
import nodemailer, { Transporter } from 'nodemailer';

type Template =
  | { kind: 'verify'; link: string }
  | { kind: 'reset'; link: string }
  | { kind: 'betSettled'; status: 'WON' | 'LOST' | 'REFUNDED'; amount: string; betId: string }
  | { kind: 'supportReply'; subject: string };

/** тексти листів двома мовами, мова береться з профілю отримувача */
const TEXTS: Record<Language, (t: Template) => { subject: string; html: string }> = {
  uk: (t) => {
    switch (t.kind) {
      case 'verify':
        return {
          subject: 'Bet – підтвердження електронної пошти',
          html: `<p>Вітаємо у Bet!</p><p>Щоб активувати обліковий запис, перейдіть за посиланням (діє 24 години):</p><p><a href="${t.link}">${t.link}</a></p>`,
        };
      case 'reset':
        return {
          subject: 'Bet – відновлення пароля',
          html: `<p>Ви запросили відновлення пароля.</p><p>Посилання діє 30 хвилин:</p><p><a href="${t.link}">${t.link}</a></p><p>Якщо це були не ви – просто проігноруйте лист.</p>`,
        };
      case 'betSettled': {
        const s = { WON: 'виграла', LOST: 'програла', REFUNDED: 'повернена' }[t.status];
        return {
          subject: `Bet – ставку розраховано`,
          html: `<p>Ваша ставка ${t.betId.slice(0, 8)} ${s}.</p><p>Сума: <b>${t.amount} VC</b></p>`,
        };
      }
      case 'supportReply':
        return {
          subject: 'Bet – нова відповідь служби підтримки',
          html: `<p>Оператор відповів на ваше звернення «${t.subject}».</p>`,
        };
    }
  },
  en: (t) => {
    switch (t.kind) {
      case 'verify':
        return {
          subject: 'Bet – confirm your email',
          html: `<p>Welcome to Bet!</p><p>To activate your account, follow the link (valid for 24 hours):</p><p><a href="${t.link}">${t.link}</a></p>`,
        };
      case 'reset':
        return {
          subject: 'Bet – password reset',
          html: `<p>You requested a password reset.</p><p>The link is valid for 30 minutes:</p><p><a href="${t.link}">${t.link}</a></p><p>If it wasn't you, just ignore this email.</p>`,
        };
      case 'betSettled': {
        const s = { WON: 'won', LOST: 'lost', REFUNDED: 'was refunded' }[t.status];
        return {
          subject: 'Bet – your bet is settled',
          html: `<p>Your bet ${t.betId.slice(0, 8)} ${s}.</p><p>Amount: <b>${t.amount} VC</b></p>`,
        };
      }
      case 'supportReply':
        return {
          subject: 'Bet – new reply from support',
          html: `<p>An operator replied to your ticket “${t.subject}”.</p>`,
        };
    }
  },
};

/** листи через SMTP (у розробці Mailpit, вебінтерфейс http://localhost:8025) */
@Injectable()
export class MailService {
  private readonly log = new Logger(MailService.name);
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor(config: ConfigService) {
    this.transporter = nodemailer.createTransport({
      host: config.get('SMTP_HOST', 'localhost'),
      port: Number(config.get('SMTP_PORT', 1025)),
      secure: false,
    });
    this.from = config.get('MAIL_FROM', 'Bet <no-reply@bet.local>');
  }

  /** помилка пошти не має ламати основну дію, тому просто пишемо її в лог */
  async send(to: string, lang: Language, template: Template) {
    const { subject, html } = TEXTS[lang](template);
    try {
      await this.transporter.sendMail({ from: this.from, to, subject, html });
    } catch (e) {
      this.log.warn(`Не вдалося надіслати лист на ${to}: ${(e as Error).message}`);
    }
  }
}

/** глобальний модуль пошти */
@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
