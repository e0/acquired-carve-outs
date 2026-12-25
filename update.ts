import puppeteer from "puppeteer";
import fs from "fs";

const file = fs.readFileSync("public/carve-outs.json", "utf8");
let episodes: { url: string; [key: string]: unknown }[] = JSON.parse(file);

const browser = await puppeteer.launch();
const page = await browser.newPage();

const getCareveoutsForPage = async (url: string) => {
  await page.goto(url);

  const title = await page.$eval("h1", (el) => el.textContent?.trim());

  const metadata = await page.evaluate(() => {
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(script.textContent || "");
        if (data["@type"] === "PodcastEpisode") {
          return {
            episodeNumber: data.episodeNumber,
            seasonNumber: data.partOfSeason?.seasonNumber,
            datePublished: data.datePublished,
          };
        }
      } catch {}
    }
    return null;
  });

  const episodeParts: string[] = [];
  if (metadata?.seasonNumber !== undefined && metadata?.seasonNumber !== null) {
    episodeParts.push(`Season ${metadata.seasonNumber}`);
  }
  if (metadata?.episodeNumber !== undefined && metadata?.episodeNumber !== null) {
    episodeParts.push(`Episode ${metadata.episodeNumber}`);
  }
  const episode = episodeParts.join(", ");

  const date = metadata?.datePublished
    ? new Date(metadata.datePublished).toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
      })
    : "";

  const carveOuts = await page.evaluate(() => {
    const items: { name: string; link: string | null; carver?: string }[] = [];
    const visitedLists = new Set<Element>();
    const sectionHeadings = new Set([
      "books",
      "articles",
      "podcasts",
      "music",
      "movies",
      "apps",
      "products",
      "video",
      "videos",
      "video games",
      "parenting",
    ]);

    const headings = document.querySelectorAll("strong, h1, h2, h3, h4, h5, h6");
    for (const heading of headings) {
      if (!heading.textContent?.toLowerCase().includes("carve")) continue;

      let searchFrom = heading.tagName === "STRONG" ? heading.parentElement : heading;
      let nextElement = searchFrom?.nextElementSibling;
      while (nextElement && nextElement.tagName !== "UL") {
        nextElement = nextElement.nextElementSibling;
      }

      if (nextElement && nextElement.tagName === "UL" && !visitedLists.has(nextElement)) {
        visitedLists.add(nextElement);
        nextElement.querySelectorAll("li").forEach((li) => {
          // Skip parent <li> elements that wrap a nested list
          if (li.querySelector("ul, ol")) return;

          const rawText = li.innerText
            .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          const linkElement = li.querySelector("a");
          const link = linkElement ? linkElement.href : null;

          if (!rawText) return;
          if (!link && sectionHeadings.has(rawText.toLowerCase())) return;

          const emDashMatch = rawText.match(/^(Ben|David)\s*[—–]\s*(.+)$/i);
          let name = rawText;
          let carver: string | undefined;

          if (emDashMatch) {
            carver = emDashMatch[1];
            name = emDashMatch[2].trim();
          } else {
            const colonIdx = rawText.indexOf(":");
            if (colonIdx > 0) {
              const left = rawText.slice(0, colonIdx).trim();
              const right = rawText.slice(colonIdx + 1).trim();
              if (right && !/https?$/i.test(left)) {
                carver = left;
                name = right;
              }
            }
          }

          if (!name) return;

          const item: { name: string; link: string | null; carver?: string } = {
            name,
            link,
          };
          if (carver) {
            item.carver = carver;
          }

          items.push(item);
        });
      }
    }
    return items;
  });

  return { title, episode, date, carveOuts, url };
};

const getEpisodeUrls = async (url: string) => {
  await page.goto(url);

  const urls = await page.evaluate(() => {
    const items: string[] = [];
    document.querySelectorAll(".playlist-block-item").forEach((el) => {
      const link = el.querySelector("a[href]") as HTMLAnchorElement;
      if (link) {
        items.push(link.href);
      }
    });
    return items;
  });

  return urls;
};

const episodesPageUrl = `https://www.acquired.fm/episodes`;
const existingUrls = new Set(episodes.map((episode) => episode.url));
const episodeUrls = await getEpisodeUrls(episodesPageUrl);

// iterate in date desc order (as listed on the site) and stop at the first
// already-known episode — everything older has already been processed
const newEpisodes: typeof episodes = [];
for (const url of episodeUrls) {
  if (existingUrls.has(url)) {
    console.log(`Reached already-saved episode ${url}, stopping`);
    break;
  }
  console.log(`Getting carveouts for episode ${url}`);
  const carveOuts = await getCareveoutsForPage(url);
  if (carveOuts.carveOuts.length === 0) {
    console.log(`No carveouts found for episode ${url}`);
  } else {
    newEpisodes.push(carveOuts);
  }
}

// new episodes were collected newest-first; append in chronological order
episodes.push(...newEpisodes.reverse());

// write to careve-outs.json
fs.writeFileSync("public/carve-outs.json", JSON.stringify(episodes, null, 2));

await browser.close();
