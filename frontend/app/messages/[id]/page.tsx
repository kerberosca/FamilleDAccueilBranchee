"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Card } from "../../../components/ui/card";
import { RequireAuth } from "../../../components/require-auth";
import { ApiError, apiGet, apiPost } from "../../../lib/api";
import { useAuth } from "../../../lib/auth-context";
import { getAuthSessionVersion } from "../../../lib/auth-session";
import { FamilySubscriptionSummary, useFamilyReadiness } from "../../../lib/family-readiness";

const IS_FAMILY_DEMO = process.env.NEXT_PUBLIC_DEMO_MODE === "true";

type MeResponse = { role: "FAMILY" | "RESOURCE" | "ADMIN" };

type Message = {
  id: string;
  content: string;
  createdAt: string;
  senderRole: "FAMILY" | "RESOURCE";
};

type ConversationDetail = {
  id: string;
  createdAt: string;
  updatedAt: string;
  family: { id: string; displayName: string };
  resource: { id: string; displayName: string };
  messages: Message[];
};

export default function ConversationPage() {
  const params = useParams();
  const conversationId = typeof params.id === "string" ? params.id : "";
  const { accessToken, isAuthLoading } = useAuth();
  // Un changement de compte ou de destinataire réinitialise le brouillon, un renouvellement de jeton le conserve.
  return <ConversationThread key={`${getAuthSessionVersion()}:${conversationId}`}
    conversationId={conversationId} accessToken={accessToken} isAuthLoading={isAuthLoading} />;
}

function ConversationThread({ conversationId, accessToken, isAuthLoading }: {
  conversationId: string;
  accessToken: string | null;
  isAuthLoading: boolean;
}) {
  const router = useRouter();
  const { isOpen: isFamilyBillingOpen } = useFamilyReadiness();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [familySubscription, setFamilySubscription] = useState<FamilySubscriptionSummary | null>(null);
  const [conversation, setConversation] = useState<ConversationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newMessage, setNewMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const refreshRequest = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isAuthLoading || !accessToken || !conversationId) return;
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      setError(null);
      setMe(null);
      setConversation(null);
      try {
        const meData = await apiGet<MeResponse>("/users/me", { token: accessToken });
        const [convData, subscription] = await Promise.all([
          apiGet<ConversationDetail>(`/messaging/conversations/${conversationId}`, { token: accessToken }),
          meData.role === "FAMILY"
            ? apiGet<FamilySubscriptionSummary>("/billing/family/subscription", { token: accessToken })
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setMe(meData);
        setFamilySubscription(subscription);
        setConversation(convData);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Conversation introuvable.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [accessToken, conversationId, isAuthLoading]);

  const refresh = useCallback(async () => {
    if (!accessToken || sending || refreshRequest.current || document.hidden) return;
    const request = new AbortController();
    refreshRequest.current = request;
    setRefreshing(true);
    const timeout = window.setTimeout(() => request.abort(), 15_000);
    try {
      const latest = await apiGet<ConversationDetail>(`/messaging/conversations/${conversationId}`, {
        token: accessToken, signal: request.signal, cache: "no-store"
      });
      if (refreshRequest.current !== request || latest.id !== conversationId) return;
      setConversation(current => current && Date.parse(latest.updatedAt) < Date.parse(current.updatedAt) ? current : latest);
      setRefreshFailed(false);
    } catch (err) {
      if (refreshRequest.current !== request) return;
      if (err instanceof ApiError && [401, 403, 404].includes(err.statusCode)) {
        setConversation(null);
        setError(err.message);
      } else {
        setRefreshFailed(true);
      }
    } finally {
      window.clearTimeout(timeout);
      if (refreshRequest.current === request) {
        refreshRequest.current = null;
        setRefreshing(false);
      }
    }
  }, [accessToken, conversationId, sending]);

  const active = !loading && conversation?.id === conversationId;
  useEffect(() => {
    if (!active || sending) return;
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      refreshRequest.current?.abort();
      refreshRequest.current = null;
      setRefreshing(false);
    };
  }, [active, refresh, sending]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversation?.messages?.length]);

  const onSubmitMessage = async (e: FormEvent) => {
    e.preventDefault();
    if (!accessToken || !conversationId || !newMessage.trim()) return;
    // Une lecture commencée avant l'envoi ne peut remplacer le message qui vient de partir.
    refreshRequest.current?.abort();
    refreshRequest.current = null;
    setSending(true);
    setError(null);
    try {
      const updated = await apiPost<ConversationDetail>(`/messaging/conversations/${conversationId}/messages`, {
        token: accessToken,
        body: { content: newMessage.trim() },
      });
      setConversation(updated);
      setRefreshFailed(false);
      setNewMessage("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Envoi impossible.");
    } finally {
      setSending(false);
    }
  };

  const familyCanReply = me?.role !== "FAMILY" || Boolean(familySubscription?.hasPremiumAccess);
  const familyAccessMessage = familySubscription?.needsAdminReview
    ? "Votre ancien abonnement doit être vérifié par l'équipe FAB avant de reprendre les échanges."
    : isFamilyBillingOpen
      ? "Votre abonnement famille doit être actif pour envoyer un message. La conversation demeure accessible en lecture."
      : "L'envoi de messages sera accessible à l'ouverture des abonnements famille. La conversation demeure accessible en lecture.";

  return (
    <main className="relative isolate overflow-hidden px-4 pb-16 pt-8 sm:px-6 lg:px-8">
      <div className="pointer-events-none absolute inset-0 -z-10">
        <div
          className="absolute inset-0"
          style={{
            backgroundImage:
              "radial-gradient(980px 420px at -10% -8%, rgba(242,157,82,0.18), transparent), radial-gradient(760px 360px at 108% 4%, rgba(118,106,204,0.24), transparent), linear-gradient(180deg, #130e2d 0%, #100c26 60%, #0d0a1f 100%)",
          }}
          aria-hidden
        />
      </div>

      <div className="mx-auto max-w-4xl space-y-4">
        <div className="flex items-center gap-2">
          <Link href="/messages" className="text-sm font-medium text-[#b9ccff] no-underline hover:text-[#d3dfff]">
            Retour messages
          </Link>
        </div>

        <section className="rounded-[24px] border border-white/20 bg-gradient-to-r from-[#22184f]/85 via-[#261d57]/78 to-[#2e2462]/74 p-6 text-white shadow-[0_20px_52px_-38px_rgba(8,6,26,0.95)]">
          <h1 className="text-2xl font-semibold sm:text-3xl">Conversation</h1>
          <p className="mt-2 text-sm text-[#ebe6ff] sm:text-base">
            {IS_FAMILY_DEMO
              ? "Conversation de démonstration : aucun vrai allié ne reçoit ou ne répond aux messages."
              : "Les messages s’actualisent toutes les 30 secondes lorsque cet onglet est visible."}
          </p>
        </section>

        <RequireAuth>
          {loading ? <Alert tone="info">Chargement…</Alert> : null}
          {error ? <Alert tone="error">{error}</Alert> : null}

          {!loading && conversation && conversation.id === conversationId ? (
            <>
              <Card className="flex flex-wrap items-center justify-between gap-2 border-[#4e4771] bg-[#171134]/75 backdrop-blur-sm">
                <p className="text-sm text-slate-300 [overflow-wrap:anywhere]">
                  Avec{" "}
                  {me?.role === "ADMIN"
                    ? `${conversation.family?.displayName ?? "—"} — ${conversation.resource?.displayName ?? "—"}`
                    : me?.role === "FAMILY"
                      ? conversation.resource?.displayName
                      : conversation.family?.displayName}
                </p>
                <Button type="button" variant="secondary" onClick={refresh} disabled={refreshing || sending}>
                  {refreshing ? "Actualisation…" : "Actualiser les messages"}
                </Button>
              </Card>
              {refreshFailed && <Alert tone="info">Actualisation impossible. Réessayez dans quelques instants.</Alert>}

              <Card className="flex max-h-[70vh] flex-col border-[#4e4771] bg-[#171134]/75 p-0 backdrop-blur-sm">
                <div role="log" aria-label="Messages de la conversation" className="flex-1 space-y-2 overflow-y-auto p-3">
                  {conversation.messages?.map((msg) => {
                    const isMe = me?.role === msg.senderRole;
                    const senderLabel =
                      me?.role === "ADMIN" ? (msg.senderRole === "FAMILY" ? "Famille" : "Allié") : isMe ? "Vous" : "Autre";
                    return (
                      <div
                        key={msg.id}
                        className={`rounded-xl border px-3 py-2 text-sm ${
                          isMe
                            ? "ml-8 border-[#6f8fe2]/35 bg-[#2a3f78]/45"
                            : "mr-8 border-[#4f476f] bg-[#110d2a]"
                        }`}
                      >
                        <span className="font-medium text-white">{senderLabel}</span>
                        <span className="ml-2 whitespace-pre-wrap text-slate-200 [overflow-wrap:anywhere]">{msg.content}</span>
                        <p className="mt-1 text-xs text-slate-400">{new Date(msg.createdAt).toLocaleString("fr-CA")}</p>
                      </div>
                    );
                  })}
                  <div ref={bottomRef} />
                </div>

                {me?.role === "ADMIN" ? (
                  <div className="border-t border-[#4f476f] p-3">
                    <Alert tone="info">Lecture seule : les administrateurs ne peuvent pas envoyer de messages ici.</Alert>
                  </div>
                ) : me?.role === "FAMILY" && !familyCanReply ? (
                  <div className="border-t border-[#4f476f] p-3">
                    <Alert tone="info">{familyAccessMessage}</Alert>
                  </div>
                ) : (
                  <form onSubmit={onSubmitMessage} className="flex gap-2 border-t border-[#4f476f] p-3">
                    <input
                      type="text"
                      className="min-w-0 flex-1 rounded-md border border-[#4f476f] bg-[#0f0b24] px-3 py-2 text-sm text-slate-100 placeholder:text-[#8b84ad] focus:border-[#6f8fe2] focus:outline-none focus:ring-1 focus:ring-[#6f8fe2]/35"
                      aria-label="Votre message"
                      disabled={sending}
                      placeholder="Votre message…"
                      value={newMessage}
                      onChange={(e) => setNewMessage(e.target.value)}
                      required
                    />
                    <Button
                      type="submit"
                      disabled={sending || !newMessage.trim()}
                      className="!rounded-xl !bg-[#3567b7] !font-semibold hover:!bg-[#2f5da6]"
                    >
                      {sending ? "Envoi…" : "Envoyer"}
                    </Button>
                  </form>
                )}
              </Card>
            </>
          ) : null}

          {!loading && !conversation && !error ? (
            <Button
              variant="secondary"
              onClick={() => router.push("/messages")}
              className="!rounded-xl !bg-[#262148] !text-[#ece8ff] hover:!bg-[#30295a]"
            >
              Retour aux messages
            </Button>
          ) : null}
        </RequireAuth>
      </div>
    </main>
  );
}
