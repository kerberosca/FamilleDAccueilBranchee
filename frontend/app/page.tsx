"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { useFamilyReadiness } from "../lib/family-readiness";
import { FamilyDemoHome } from "../components/family-demo-home";

const IS_FAMILY_DEMO = process.env.NEXT_PUBLIC_DEMO_MODE === "true";

type LaunchAudience = {
  label: string;
  description: string;
  poster: string;
  href: string;
  theme: "ally" | "family";
  video?: { src: string; captions?: string };
};

const LAUNCH_AUDIENCES: LaunchAudience[] = [
  {
    label: "Alliés",
    description: "Comment offrir du soutien avec FAB",
    poster: "/images/accueil-allies.webp",
    href: "#espace-allies",
    theme: "ally",
  },
  {
    label: "Familles d’accueil",
    description: "Comment trouver du soutien avec FAB",
    poster: "/images/accueil-familles.webp",
    href: "#espace-familles",
    theme: "family",
  },
];

const AUDIENCE_STYLES = {
  ally: {
    border: "border-[#69aaf4]",
    poster: "from-transparent via-transparent to-[#071a35]/65",
    button: "bg-[#164e9f] hover:bg-[#123f82]",
  },
  family: {
    border: "border-[#ffa65d]",
    poster: "from-transparent via-transparent to-[#351306]/70",
    button: "bg-[#ad4115] hover:bg-[#903411]",
  },
};

const ALLY_TYPES = [
  {
    title: "Gardien compétent",
    text: "Offrez une présence fiable, rassurante et adaptée aux enfants des familles d'accueil.",
    image: "/images/Gardiens compétant.png",
  },
  {
    title: "Entretien Ménage",
    text: "Aidez avec l'entretien du foyer quand le quotidien déborde et que chaque geste compte.",
    image: "/images/Entretien Ménage.png",
  },
  {
    title: "Tutorat",
    text: "Soutenez les apprentissages, les devoirs et la confiance scolaire des jeunes.",
    image: "/images/Tutorat.png",
  },
];

const STEPS = [
  {
    title: "1. Vous remplissez le formulaire",
    text: "On recueille votre type d'aide, votre secteur, vos disponibilités et vos engagements.",
  },
  {
    title: "2. Votre profil est valide",
    text: "FAB vérifie les informations utiles avant de rendre votre profil visible aux familles.",
  },
  {
    title: "3. Les familles vous contactent",
    text: "Vous recevez des demandes proches de votre secteur, selon ce que vous offrez.",
  },
  {
    title: "4. L'entente reste humaine",
    text: "Vous convenez directement des détails avec la famille, clairement et simplement.",
  },
];

const TRUST_POINTS = [
  "Profil encadré avant publication",
  "Types d'aide clairement présentés",
  "Mise en relation locale et respectueuse",
];

const FSA_REGEX = /^[A-Z][0-9][A-Z]$/;
const FULL_POSTAL_REGEX = /^[A-Z][0-9][A-Z][0-9][A-Z][0-9]$/;

function normalizePostalCode(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

function isValidPostalCode(value: string): boolean {
  return FSA_REGEX.test(value) || FULL_POSTAL_REGEX.test(value);
}


function LaunchAudienceCard({ audience }: { audience: LaunchAudience }) {
  const { label, description, poster, href, theme, video } = audience;
  const styles = AUDIENCE_STYLES[theme];
  const titleId = `${theme}-launch-title`;

  return (
    <article
      aria-labelledby={titleId}
      className={`min-w-0 rounded-[22px] border-2 bg-white p-2.5 text-[#21183f] shadow-xl sm:p-3 ${styles.border}`}
    >
      {video ? (
        <div>
          <h2 id={titleId} className="sr-only">{label}</h2>
          <video
            className="aspect-video w-full rounded-xl bg-[#21183f] object-contain"
            aria-label={`${label} – ${description}`}
            src={video.src}
            poster={poster}
            controls
            playsInline
            preload="none"
          >
            {video.captions ? <track kind="captions" src={video.captions} srcLang="fr" label="Français" /> : null}
          </video>
        </div>
      ) : (
        <div className="relative isolate flex aspect-video min-h-40 items-center justify-end overflow-hidden rounded-xl bg-[#21183f] px-3 text-white sm:px-4">
          <Image
            src={poster}
            alt=""
            fill
            sizes="(min-width: 768px) 420px, (min-width: 640px) 50vw, 100vw"
            className="-z-20 object-cover"
            unoptimized
          />
          <div className={`absolute inset-0 -z-10 bg-gradient-to-r ${styles.poster}`} aria-hidden />
          <div className="w-[46%] text-center">
            <h2 id={titleId} className="text-balance text-xl font-semibold leading-tight lg:text-2xl">{label}</h2>
            <p className="mt-1 text-sm leading-snug lg:text-base">{description}</p>
            <p className="mt-2 text-xs font-medium text-white/90">Vidéo à venir</p>
          </div>
        </div>
      )}

      <div className="grid gap-2 px-2 pb-1 pt-3 sm:px-4">
        <a
          href={href}
          className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-3 py-2 text-center font-semibold text-white no-underline transition-colors hover:text-white sm:text-lg ${styles.button}`}
        >
          {label} <span aria-hidden>→</span>
        </a>
        {theme === "ally" ? (
          <Link
            href="/devenir-allie"
            className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#c2cde0] px-3 py-2 text-center text-sm font-semibold text-[#164e9f] no-underline transition-colors hover:bg-[#edf4ff] hover:text-[#123f82]"
          >
            Découvrir le rôle d’allié
          </Link>
        ) : null}
      </div>
    </article>
  );
}

export default function HomePage() {
  return IS_FAMILY_DEMO ? <FamilyDemoHome /> : <RegularHomePage />;
}

function RegularHomePage() {
  const router = useRouter();
  const { isOpen: isFamilyBillingOpen } = useFamilyReadiness();
  const [postalCode, setPostalCode] = useState("");
  const [tags, setTags] = useState("");
  const [deliveryMode, setDeliveryMode] = useState<"IN_PERSON" | "REMOTE">("IN_PERSON");
  const [error, setError] = useState<string | null>(null);

  const normalizedPostal = normalizePostalCode(postalCode);
  const isPostalValid = isValidPostalCode(normalizedPostal);

  const handleFamilySearch = (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!normalizedPostal) {
      setError("Entrez un code postal.");
      return;
    }

    if (!isValidPostalCode(normalizedPostal)) {
      setError("Code postal invalide. Exemples valides: H2X ou H2X1Y4.");
      return;
    }

    const params = new URLSearchParams({ postalCode: normalizedPostal, deliveryMode });
    if (tags.trim()) params.set("tags", tags.trim());
    router.push(`/search?${params.toString()}`);
  };

  return (
    <main className="bg-[#261b55] text-white">
      <section className="relative isolate overflow-hidden" aria-labelledby="launch-title">
        <Image
          src="/images/hero-fab.png"
          alt="Parent et enfant au coucher du soleil."
          fill
          priority
          className="object-cover object-[center_35%]"
          unoptimized
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#1a122d]/85 via-[#251850]/60 to-[#261b55]" aria-hidden />

        <div className="relative mx-auto max-w-4xl px-4 py-10 sm:px-6 sm:py-14">
          <div className="mx-auto max-w-3xl text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#f8c27f] sm:text-sm">
              Famille d’accueil branchée
            </p>
            <h1 id="launch-title" className="mt-3 text-balance text-3xl font-semibold leading-tight sm:text-5xl">
              Du soutien pour les familles d’accueil, à portée de main.
            </h1>
            <p className="mx-auto mt-4 max-w-xl text-base leading-6 text-[#f3edff] sm:text-lg">
              FAB est maintenant accessible. Choisissez votre parcours pour découvrir comment offrir ou trouver du soutien.
            </p>
          </div>
          <div className="mx-auto mt-7 grid max-w-md gap-4 sm:max-w-none sm:grid-cols-2 sm:gap-5">
            {LAUNCH_AUDIENCES.map((audience) => <LaunchAudienceCard key={audience.theme} audience={audience} />)}
          </div>
        </div>
      </section>

      <section
        id="espace-allies"
        tabIndex={-1}
        aria-labelledby="espace-allies-title"
        className="scroll-mt-40 bg-[#f7f4ff] py-14 text-[#21183f] sm:scroll-mt-32 sm:py-16 lg:scroll-mt-24"
      >
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="grid gap-8 lg:grid-cols-[0.78fr_1.22fr] lg:items-center">
            <div>
              <h2 id="espace-allies-title" className="text-3xl font-semibold leading-tight sm:text-4xl">
                Offrir du soutien comme allié
              </h2>
              <p className="mt-4 text-base leading-7 text-[#554c76]">
                Proposez du gardiennage, de l’entretien ménager ou du tutorat. L’inscription est gratuite et FAB vérifie
                votre profil avant de le publier.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              {ALLY_TYPES.map((type) => (
                <article key={type.title} className="rounded-2xl border border-[#d9d2ed] bg-white p-3 shadow-sm">
                  <div className="relative h-24 w-full overflow-hidden rounded-[22px] bg-[#f8f7fb]">
                    <Image src={type.image} alt={type.title} fill className="object-contain object-center" unoptimized />
                  </div>
                  <p className="mt-2 text-sm leading-6 text-[#625a7d]">{type.text}</p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="bg-white py-14 text-[#21183f] sm:py-16">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="grid gap-8 lg:grid-cols-[1fr_1fr] lg:items-center">
            <div className="relative min-h-[360px] overflow-hidden rounded-lg border border-[#ded8f0] bg-[#f1edff] sm:min-h-[430px]">
              <Image
                src="/images/allies-types.jpg"
                alt="Types d'alliés disponibles sur la plateforme."
                fill
                className="object-contain object-center"
                unoptimized
              />
            </div>

            <div>
              <p className="text-sm font-semibold uppercase tracking-[0.12em] text-[#62beab]">Inscription</p>
              <h2 className="mt-2 text-3xl font-semibold leading-tight sm:text-4xl">
                Un parcours clair avant d'être visible.
              </h2>
              <div className="mt-6 grid gap-3">
                {STEPS.map((step) => (
                  <article key={step.title} className="rounded-lg border border-[#ded8f0] bg-[#fbfaff] p-4">
                    <h3 className="font-semibold">{step.title}</h3>
                    <p className="mt-1 text-sm leading-6 text-[#625a7d]">{step.text}</p>
                  </article>
                ))}
              </div>
              <Link
                href="/onboarding/resource"
                className="mt-6 inline-flex rounded-xl bg-[#164e9f] px-5 py-3 text-sm font-semibold text-white no-underline transition-colors hover:bg-[#123f82] hover:text-white"
              >
                Devenir allié
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section className="relative isolate overflow-hidden py-16 sm:py-20">
        <Image src="/images/bottom-fab.png" alt="" fill className="object-cover object-center" unoptimized aria-hidden />
        <div className="absolute inset-0 bg-gradient-to-r from-[#211446]/88 via-[#352061]/68 to-[#7a3f67]/36" aria-hidden />
        <div className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-[#261b55] to-transparent" aria-hidden />
        <div className="relative mx-auto grid max-w-6xl gap-8 px-4 sm:px-6 lg:grid-cols-[0.9fr_1.1fr] lg:items-end lg:px-8">
          <div className="rounded-[28px] border border-white/18 bg-[#21183f]/58 p-6 shadow-[0_28px_70px_-48px_rgba(9,6,28,0.9)] backdrop-blur-md sm:p-8">
            <p className="text-sm font-semibold uppercase tracking-[0.12em] text-[#f8c27f]">Confiance</p>
            <h2 className="mt-2 text-3xl font-semibold leading-tight sm:text-4xl">
              Les familles doivent sentir qu'elles sont entre bonnes mains.
            </h2>
            <p className="mt-4 max-w-xl text-base leading-7 text-[#f3edff]">
              FAB structure la rencontre pour que chaque allié présente clairement son type de soutien, où il intervient
              et ce qu'il est prêt à fournir.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {TRUST_POINTS.map((point, index) => (
              <article key={point} className="rounded-2xl border border-white/22 bg-white/14 p-4 backdrop-blur-md">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#f8c27f] text-sm font-semibold text-[#21183f]">
                  {index + 1}
                </span>
                <p className="mt-3 text-sm font-medium leading-6 text-[#f6f2ff]">{point}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section
        id="espace-familles"
        tabIndex={-1}
        aria-labelledby="espace-familles-title"
        className="scroll-mt-40 bg-[#261b55] px-4 py-14 sm:scroll-mt-32 sm:px-6 sm:py-16 lg:scroll-mt-24 lg:px-8"
      >
        <div className="mx-auto grid max-w-6xl overflow-hidden rounded-[34px] border border-white/20 bg-[#f7f4ff] text-[#21183f] shadow-[0_28px_70px_-46px_rgba(10,7,30,0.9)] lg:grid-cols-[0.95fr_1.05fr]">
          <div className="bg-gradient-to-br from-[#fff7ef] via-[#fffaf5] to-[#eee9ff] p-6 sm:p-8 lg:p-10">
            <h2 id="espace-familles-title" className="text-3xl font-semibold leading-tight sm:text-4xl">
              Trouver du soutien pour votre famille
            </h2>
            <ol className="mt-4 list-decimal space-y-2 pl-5 text-base leading-7 text-[#5d5578]">
              <li>Cherchez un allié selon le type d’aide dont vous avez besoin.</li>
              <li>Consultez les profils pour connaître les services offerts.</li>
              <li>Prenez contact selon l’accès prévu par votre abonnement.</li>
            </ol>
          </div>

          <form
            onSubmit={handleFamilySearch}
            className="p-6 sm:p-8 lg:p-10"
            aria-label="Recherche d'alliés par code postal"
          >
            <h3 className="text-2xl font-semibold leading-tight">Rechercher un allié</h3>
            <p className="mt-3 text-sm leading-6 text-[#625a7d]">
              Cherchez un service près de chez vous ou du tutorat à distance partout au Québec.
            </p>
            {!isFamilyBillingOpen ? (
              <p className="mt-3 rounded-xl border border-[#d8d1ee] bg-[#f2effb] px-3 py-2 text-sm leading-6 text-[#554c76]">
                Le répertoire est accessible en aperçu. Les coordonnées et la messagerie seront offertes à
                l'ouverture des abonnements famille.
              </p>
            ) : null}
            <div className="mt-5 grid gap-3">
              <Input
                type="text"
                value={postalCode}
                onChange={(event) => setPostalCode(normalizePostalCode(event.target.value))}
                placeholder="Code postal"
                maxLength={7}
                className="!border-[#d7d2ea] !bg-white !text-[#21183f] placeholder:!text-[#6f688e] focus:!border-[#62beab] focus:!ring-[#62beab]/30"
              />
              <select
                aria-label="Mode de prestation"
                value={deliveryMode}
                onChange={(event) => setDeliveryMode(event.target.value as "IN_PERSON" | "REMOTE")}
                className="rounded-xl border border-[#d7d2ea] bg-white px-3 py-2.5 text-sm text-[#21183f] focus:border-[#62beab] focus:outline-none focus:ring-2 focus:ring-[#62beab]/30"
              >
                <option value="IN_PERSON">Services en personne</option>
                <option value="REMOTE">Tutorat à distance</option>
              </select>
              <Input
                type="text"
                value={tags}
                onChange={(event) => setTags(event.target.value)}
                placeholder="Besoin: gardien, ménage, tutorat..."
                className="!border-[#d7d2ea] !bg-white !text-[#21183f] placeholder:!text-[#6f688e] focus:!border-[#62beab] focus:!ring-[#62beab]/30"
              />
              <Button
                type="submit"
                disabled={!isPostalValid}
                className="!rounded-xl !bg-[#3567b7] !px-5 !py-3 !font-semibold hover:!bg-[#2f5da6]"
              >
                {deliveryMode === "REMOTE" ? "Voir les tuteurs à distance" : "Voir les alliés près de moi"}
              </Button>
            </div>
            {error ? <p className="mt-3 text-sm text-[#b95035]">{error}</p> : null}
          </form>
        </div>
      </section>
    </main>
  );
}
