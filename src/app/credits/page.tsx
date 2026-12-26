import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Credits",
  description:
    "Where Tide & Tumble's tides, sea conditions, beach names and maps come from, and the licenses they are shared under.",
  alternates: { canonical: "https://tideandtumble.app/credits" },
};

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="text-ocean underline" target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

const CcBy = () => <Out href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</Out>;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="font-display text-base font-bold">{title}</h2>
      <div className="mt-1 space-y-2">{children}</div>
    </section>
  );
}

/** Every source the app shows something from, credited as its license asks. The footer of every page links here. */
export default function CreditsPage() {
  return (
    <main className="mx-auto w-full max-w-md flex-1 px-5 py-8 font-body text-ink">
      <nav className="font-body text-xs text-ink-soft">
        <Link href="/" className="text-ocean hover:underline">
          Tide &amp; Tumble
        </Link>{" "}
        › <span>Credits</span>
      </nav>

      <h1 className="mt-2 font-display text-2xl font-bold">Credits</h1>
      <p className="mt-1 text-sm text-ink-soft">Where the numbers, names and maps come from.</p>

      <div className="mt-5 space-y-5 text-sm leading-relaxed">
        <Section title="United States">
          <p>
            Tides are the predictions of NOAA&apos;s Center for Operational Oceanographic Products and Services (CO-OPS).
            Surf, wind and water temperature come from NOAA&apos;s National Data Buoy Center and the tide gauges. Beach
            warnings, the rip current risk and the UV index come from the National Weather Service. All are works of the US
            Government, in the public domain.
          </p>
        </Section>

        <Section title="Australia: tides">
          <p>
            The tides are worked out on your device from the tidal constants of six gauges on the New South Wales South
            Coast, taken from:
          </p>
          <p className="rounded-2xl bg-shell/70 px-3.5 py-2.5">
            Hart-Davis, M., Dettmering, D., and Seitz, F. (2025). <i>TICON-4: TIdal CONstants based on GESLA-4 sea-level
            records.</i> SEANOE. <Out href="https://doi.org/10.17882/109129">doi.org/10.17882/109129</Out>. Licensed under{" "}
            <CcBy />.
          </p>
          <p>
            We changed them by rounding, by leaving out those under a millimeter, and by adding the level that heights are
            measured from: the lowest tide they give over 20 years.
          </p>
          <p>
            Behind them are years of sea level records that Australia&apos;s Bureau of Meteorology gave to GESLA-4, a
            worldwide archive (<Out href="https://doi.org/10.5194/essd-2026-809">Haigh and others, 2026</Out>). The{" "}
            <Out href="https://github.com/openwatersio/neaps">Neaps</Out> tide predictor (MIT license) does the sums. None of
            them has checked or endorsed what this app predicts.
          </p>
          <p>
            This is not an official tide table. Other tables measure heights from levels of their own, so theirs can be up to
            about 20 cm higher or lower, and wind and weather can move the real water by 10 cm or more.
          </p>
        </Section>

        <Section title="Australia: beaches">
          <p>
            Names, places, towns and postcodes are from the New South Wales Government&apos;s maps, licensed under <CcBy />.
            © State of New South Wales (Spatial Services, a business unit of the Department of Customer Service NSW). For
            current information go to <Out href="https://www.spatial.nsw.gov.au">spatial.nsw.gov.au</Out>. We changed capital
            letters and misspellings, added other names in use, and mark each beach by one point.
          </p>
          <p>
            Honeymoon Bay, Green Patch and Bristol Point are from the Composite Gazetteer of Australia © Commonwealth of
            Australia (Geoscience Australia), licensed under <CcBy />.
          </p>
        </Section>

        <Section title="Australia: the sea offshore">
          <p>
            Waves and wind are from NOAA&apos;s WaveWatch III and Global Forecast System models. Water temperature is NOAA
            Coral Reef Watch&apos;s CoralTemp, version 3.1, a daily satellite product (
            <Out href="https://doi.org/10.3390/rs12233856">Skirving and others, 2020</Out>). All reach us through{" "}
            <Out href="https://www.pacioos.hawaii.edu/">PacIOOS</Out>, the Pacific Islands Ocean Observing System, which NOAA
            funds as part of the U.S. Integrated Ocean Observing System and the University of Hawaii&apos;s School of Ocean and
            Earth Science and Technology coordinates.
          </p>
        </Section>

        <Section title="Australia: the UV index">
          <p>
            Based on data from <Out href="https://api.met.no/">MET Norway</Out>, the Norwegian Meteorological Institute,
            licensed under <CcBy />. It is their forecast for a clear sky; cloud usually lowers the real one. We round it,
            work out the value between two hours, and pick out the highest of each day. They have not checked or endorsed
            this app.
          </p>
        </Section>

        <Section title="Maps, pictures and sound">
          <p>
            The map is © <Out href="https://www.openstreetmap.org/copyright">OpenStreetMap</Out> contributors. ZIP codes are
            looked up by <Out href="https://zippopotam.us">Zippopotam.us</Out>.
          </p>
          <p>
            The octopus, dolphin, crab and balloon that move are{" "}
            <Out href="https://googlefonts.github.io/noto-emoji-animation/">Animated Noto Emoji</Out> by Google Fonts,
            licensed under <CcBy />. Other creatures are Microsoft&apos;s Fluent Emoji (MIT license) and Kenney&apos;s Fish
            Pack (CC0). The waves you hear are a recording in the public domain.
          </p>
        </Section>

        <p className="pt-2 text-[11px] text-ink-soft/70">
          Tide predictions are not for navigation. Something missing or wrong? Email{" "}
          <a href="mailto:hello@northglass.io" className="text-ocean underline">
            hello@northglass.io
          </a>
          .
        </p>
      </div>
    </main>
  );
}
