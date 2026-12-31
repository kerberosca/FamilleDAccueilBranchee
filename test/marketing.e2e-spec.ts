import { BadRequestException, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NewsletterCampaign } from "@prisma/client";
import { MarketingService } from "../src/modules/communications/marketing.service";
import { PrismaService } from "../src/prisma/prisma.service";

// Cette suite ne démarre ni serveur, ni client Resend, ni connexion PostgreSQL.
jest.mock("resend", () => ({ Resend: jest.fn(() => { throw new Error("Client réseau interdit dans cette suite"); }) }));
jest.mock("node:timers/promises", () => ({
  ...jest.requireActual("node:timers/promises"),
  setTimeout: jest.fn(async () => undefined)
}));

const MAILBOX = "essai@example.invalid";
const OUTSIDE = "hors-selection@example.invalid";
const campaign: NewsletterCampaign = {
  id: "campagne", subject: "Édition", title: "Actualités", body: "Bonjour", photo: null,
  button: null, link: null, group: "Familles", status: "PROCESSING", recipients: 0, scheduledAt: null, sentAt: null,
  segmentId: null, broadcastId: null, createdAt: new Date(), updatedAt: new Date(), error: null
};
const ok = <T>(data: T) => ({ data, error: null });
const recipient = (email = MAILBOX) => ({ email, firstName: "Essai" });
const contact = (email = MAILBOX, unsubscribed = false) => ({ email, id: "contact-" + email, unsubscribed });
const page = (...contacts: ReturnType<typeof contact>[]) => ok({ data: contacts, has_more: false });

function fixture() {
  const config = new ConfigService({
    EMAIL_DELIVERY_MODE: "allowlist", EMAIL_ALLOWLIST: MAILBOX, NEWSLETTER_TEST_EMAIL: MAILBOX,
    APP_FRONTEND_URL: "https://fab.example.invalid", EMAIL_FROM: "FAB <info@example.invalid>",
    NEWSLETTER_SENDER_ADDRESS: "Adresse fictive", RESEND_WEBHOOK_SECRET: "verification-simulee"
  });
  const db = {
    newsletterSubscriber: {
      findMany: jest.fn().mockResolvedValue([recipient()]),
      count: jest.fn().mockResolvedValue(1), updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    newsletterCampaign: {
      findFirst: jest.fn().mockResolvedValue({ id: "historique" }),
      update: jest.fn().mockResolvedValue(campaign), findUnique: jest.fn().mockResolvedValue(campaign)
    },
    newsletterEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) }
  };
  const provider = {
    segments: { list: jest.fn().mockResolvedValue(page()), create: jest.fn().mockResolvedValue(ok({ id: "nouveau-segment" })) },
    contacts: {
      list: jest.fn().mockResolvedValue(page(contact())),
      create: jest.fn().mockResolvedValue(ok({ id: "fiche" })),
      segments: { remove: jest.fn().mockResolvedValue(ok({ deleted: true })), add: jest.fn().mockResolvedValue(ok({ id: "fiche" })) }
    },
    broadcasts: {
      list: jest.fn().mockResolvedValue(page()),
      recipients: jest.fn(),
      create: jest.fn().mockResolvedValue(ok({ id: "diffusion" })),
      send: jest.fn().mockResolvedValue(ok({ id: "diffusion" }))
    },
    webhooks: { verify: jest.fn() }
  };
  const marketing = new MarketingService(config, db as unknown as PrismaService);
  Object.defineProperty(marketing, "client", { value: () => provider });
  return { marketing, provider, db, config };
}

describe("Resend Marketing simulé, contrôles au dernier moment", () => {
  it("simule une édition de 1 000 adresses avec dix pages de contrôle sans appel réseau", async () => {
    const { db, provider, config, marketing } = fixture();
    config.set("EMAIL_DELIVERY_MODE", "live");
    const contacts = Array.from({ length: 1000 }, (_, i) => contact("fab-" + i + "@example.invalid"));
    db.newsletterSubscriber.findMany.mockResolvedValue(contacts.map(row => recipient(row.email)));
    db.newsletterSubscriber.count.mockImplementation(async ({ where }) => typeof where.email === "string" ? 1 : where.email.in.length);
    provider.contacts.list.mockImplementation(async ({segmentId, after, limit}) => {
      if (!segmentId) return page();
      const start = after ? contacts.findIndex(c => c.id === after) + 1 : 0;
      return ok({ data: contacts.slice(start, start + limit), has_more: start + limit < contacts.length });
    });
    await marketing.broadcast(campaign);
    expect(provider.contacts.list).toHaveBeenCalledTimes(11);
    expect(provider.contacts.create).toHaveBeenCalledTimes(1000);
    expect(provider.broadcasts.send).toHaveBeenCalledTimes(1);
    expect(provider.broadcasts.create.mock.calls[0][0].html).toContain("{{{RESEND_UNSUBSCRIBE_URL}}}");
    expect(provider.broadcasts.create.mock.calls[0][0].html).not.toContain("cid:");
  });

  it("isole le groupe actif dans un nouveau segment et consigne la diffusion avant l’envoi", async () => {
    const { db, provider, marketing } = fixture();
    await marketing.broadcast(campaign);
    expect(db.newsletterSubscriber.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { active: true, groups: { has: "Familles" } }
    }));
    expect(provider.contacts.create).not.toHaveBeenCalled();
    expect(provider.contacts.segments.add).toHaveBeenCalledWith({
      contactId: contact().id, segmentId: "nouveau-segment"
    });
    expect(provider.contacts.list).toHaveBeenLastCalledWith(expect.objectContaining({ segmentId: "nouveau-segment" }));
    expect(provider.broadcasts.create).toHaveBeenCalledWith(expect.objectContaining({ segmentId: "nouveau-segment" }));
    expect(db.newsletterCampaign.update).toHaveBeenLastCalledWith({
      where: { id: campaign.id }, data: { broadcastId: "diffusion", recipients: 1 }
    });
    expect(db.newsletterCampaign.update.mock.invocationCallOrder.at(-1))
      .toBeLessThan(provider.broadcasts.send.mock.invocationCallOrder[0]);
    expect(provider.broadcasts.send).toHaveBeenCalledWith("diffusion");
  });

  it("prépare douze éditions avec le même segment réservé et conserve les membres déjà présents", async () => {
    const { marketing, provider, config } = fixture();
    config.set("EMAIL_DELIVERY_MODE", "live");
    const segment = { id: "nouveau-segment", name: "FAB - Infolettres" };
    provider.segments.list.mockResolvedValueOnce(page()).mockResolvedValue(ok({ data: [segment], has_more: false }));
    provider.broadcasts.list.mockResolvedValue(ok({ data: [{ id: "précédente", segment_id: segment.id, status: "sent" }], has_more: false }));
    for (let n = 1; n <= 12; n++) await marketing.broadcast({ ...campaign, id: "mois-" + n });
    expect(provider.segments.create).toHaveBeenCalledTimes(1);
    expect(provider.segments.create).toHaveBeenCalledWith({ name: segment.name });
    expect(provider.contacts.segments.add).toHaveBeenCalledTimes(1);
    expect(provider.contacts.segments.remove).not.toHaveBeenCalled();
    expect(provider.broadcasts.send).toHaveBeenCalledTimes(12);
  });

  it("retire seulement l’appartenance au segment FAB et n’utilise jamais le segment d’essai en production", async () => {
    const { marketing, provider, config, db } = fixture();
    config.set("EMAIL_DELIVERY_MODE", "live");
    provider.segments.list.mockResolvedValue(ok({ data: [
      { id:"essai", name:"FAB - Essais" }, { id:"info", name:"FAB - Infolettres" }
    ], has_more:false }));
    provider.contacts.list.mockResolvedValueOnce(page(contact(), contact(OUTSIDE)))
      .mockResolvedValueOnce(page(contact(OUTSIDE))).mockResolvedValueOnce(page(contact()));
    await marketing.broadcast(campaign);
    expect(provider.contacts.segments.remove).toHaveBeenCalledWith({ contactId: contact(OUTSIDE).id, segmentId: "info" });
    expect(provider.contacts.segments.add).toHaveBeenCalledWith({ contactId: contact().id, segmentId: "info" });
    expect(db.newsletterSubscriber.updateMany).not.toHaveBeenCalled();
    expect(provider.segments.create).not.toHaveBeenCalled();
    expect(provider.broadcasts.send).toHaveBeenCalledTimes(1);
  });

  it.each(["draft", "queued"])("ne modifie pas un segment encore lié à une édition %s", async status => {
    const { marketing, provider } = fixture();
    provider.segments.list.mockResolvedValue(ok({ data: [{id:"test", name:"FAB - Essais"}], has_more:false }));
    provider.broadcasts.list.mockResolvedValue(ok({ data: [{id:"attente", segment_id:"test", status}], has_more:false }));
    await expect(marketing.broadcast(campaign)).rejects.toThrow("autre édition");
    expect(provider.contacts.segments.remove).not.toHaveBeenCalled();
    expect(provider.contacts.segments.add).not.toHaveBeenCalled();
    expect(provider.broadcasts.send).not.toHaveBeenCalled();
  });

  it("interrompt une réutilisation étrangère ou non isolée avant de modifier les listes", async () => {
    const { marketing, provider, db } = fixture();
    provider.segments.list.mockResolvedValue(ok({ data: [{id:"test", name:"FAB - Essais"}], has_more:false }));
    db.newsletterCampaign.findFirst.mockResolvedValueOnce(null);
    await expect(marketing.broadcast(campaign)).rejects.toThrow("non reconnu");
    provider.contacts.list.mockResolvedValueOnce(page(contact(),contact(OUTSIDE))).mockResolvedValueOnce(page(contact(OUTSIDE)));
    await expect(marketing.broadcast(campaign)).rejects.toThrow("non autorisée");
    expect(provider.contacts.segments.remove).not.toHaveBeenCalled();
    expect(provider.contacts.segments.add).not.toHaveBeenCalled();
    expect(provider.broadcasts.send).not.toHaveBeenCalled();
  });

  it("arrête une pagination répétée et refuse un relevé de retraits incomplet", async () => {
    const { marketing, provider, db } = fixture();
    provider.contacts.list.mockResolvedValue(ok({ data: [contact()], has_more: true }));
    await expect(marketing.broadcast(campaign)).rejects.toThrow("Pagination");
    expect(provider.contacts.list).toHaveBeenCalledTimes(2);
    db.newsletterCampaign.findUnique.mockResolvedValue({ ...campaign, broadcastId: "envoi", status: "ACCEPTED" });
    provider.broadcasts.recipients.mockResolvedValue(ok({ data: [], has_more: true }));
    await expect(marketing.withdrawals("campagne")).rejects.toThrow("incomplète");
    expect(provider.broadcasts.send).not.toHaveBeenCalled();
  });

  it("refuse toute adresse hors liste et ne crée aucun segment", async () => {
    const { marketing, db, provider } = fixture();
    db.newsletterSubscriber.findMany.mockResolvedValue([recipient(), recipient(OUTSIDE)]);
    await expect(marketing.broadcast(campaign)).rejects.toThrow(BadRequestException);
    expect(provider.contacts.list).not.toHaveBeenCalled();
    expect(provider.segments.create).not.toHaveBeenCalled();
    expect(provider.broadcasts.send).not.toHaveBeenCalled();
  });

  it("reporte un désabonnement du fournisseur dans FAB sans réinscrire la personne", async () => {
    const { db, marketing, provider } = fixture();
    provider.contacts.list.mockResolvedValue(page(contact(MAILBOX.toUpperCase(), true)));
    await expect(marketing.broadcast(campaign)).rejects.toThrow(BadRequestException);
    expect(db.newsletterSubscriber.updateMany).toHaveBeenCalledWith({
      where: { email: MAILBOX, active: true },
      data: expect.objectContaining({ active: false, welcomeAt: null, unsubscribedAt: expect.any(Date) })
    });
    expect(provider.contacts.create).not.toHaveBeenCalled();
    expect(provider.contacts.segments.add).not.toHaveBeenCalled();
    expect(provider.broadcasts.create).not.toHaveBeenCalled();
    expect(provider.broadcasts.send).not.toHaveBeenCalled();
  });

  it.each([
    ["supprimé", page()],
    ["remplacé", page(contact(OUTSIDE))],
    ["désabonné", page(contact(MAILBOX, true))],
    ["ajouté", page(contact(), contact(OUTSIDE))]
  ] as const)("bloque le segment si un contact est %s après la création du brouillon", async (_, changed) => {
    const { provider, marketing } = fixture();
    provider.contacts.list.mockResolvedValueOnce(page()).mockResolvedValueOnce(changed);
    await expect(marketing.broadcast(campaign)).rejects.toThrow(BadRequestException);
    expect(provider.contacts.create).toHaveBeenCalledWith(expect.objectContaining({
      email: MAILBOX, segments: [{ id: "nouveau-segment" }]
    }));
    expect(provider.broadcasts.create).toHaveBeenCalledTimes(1);
    expect(provider.broadcasts.send).not.toHaveBeenCalled();
  });

  it("interrompt la diffusion si la personne vient de quitter le groupe FAB", async () => {
    const { provider, marketing, db } = fixture();
    db.newsletterSubscriber.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    await expect(marketing.broadcast(campaign)).rejects.toThrow(BadRequestException);
    expect(db.newsletterSubscriber.count).toHaveBeenLastCalledWith({
      where: { active: true, groups: { has: "Familles" }, email: { in: [MAILBOX] } }
    });
    expect(provider.broadcasts.send).not.toHaveBeenCalled();
  });

  it.each([[799, false, false], [800, true, false], [1000, true, false], [1001, true, true]])(
    "calcule le seuil d’alerte et la limite pour %i contacts distincts", async (total, warning, exceeds) => {
      const { marketing, provider } = fixture();
      const archive = Array.from({ length: Number(total) - 1 }, (_, index) => contact(`archive-${index}@example.invalid`, true));
      provider.contacts.list.mockResolvedValue(page(...archive));
      expect(await marketing.capacity([recipient(), recipient()])).toEqual({
        used: Number(total) - 1, added: 1, limit: 1000, warning, exceeds
      });
      if (exceeds) {
        await expect(marketing.broadcast(campaign)).rejects.toThrow(BadRequestException);
        expect(provider.segments.create).not.toHaveBeenCalled();
      }
    }
  );

  it("ne traite pas une page incomplète comme une audience vide", async () => {
    const { marketing, provider } = fixture();
    provider.contacts.list.mockResolvedValue(ok({ data: [], has_more: true }));
    await expect(marketing.broadcast(campaign)).rejects.toThrow(ServiceUnavailableException);
    expect(provider.broadcasts.send).not.toHaveBeenCalled();
  });

  it("exige la vérification du contenu brut avant de comptabiliser un rebond", async () => {
    const { marketing, db, provider } = fixture();
    const headers = { id: "evt-1", timestamp: "123", signature: "simulation" };
    const payload = JSON.stringify({ type: "email.bounced", data: {
      broadcast_id: "diffusion", email_id: "message-1", to: [MAILBOX]
    } });
    provider.webhooks.verify.mockImplementationOnce(() => { throw new Error("Événement non vérifié"); });
    await expect(marketing.webhook(payload, headers)).rejects.toThrow(UnauthorizedException);
    expect(db.newsletterEvent.createMany).not.toHaveBeenCalled();
    expect(db.newsletterSubscriber.updateMany).not.toHaveBeenCalled();
    provider.webhooks.verify.mockReturnValueOnce(JSON.parse(payload));
    await marketing.webhook(payload, headers);
    expect(provider.webhooks.verify).toHaveBeenCalledWith(expect.objectContaining({ payload, headers }));
    expect(db.newsletterCampaign.findUnique).toHaveBeenCalledWith({ where: { broadcastId: "diffusion" } });
    expect(db.newsletterEvent.createMany).toHaveBeenCalledWith({
      data: [{ id: headers.id, type: "email.bounced", messageId: "message-1", campaignId: campaign.id }], skipDuplicates: true
    });
    expect(db.newsletterSubscriber.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: MAILBOX, active: true }
    }));
  });
});
