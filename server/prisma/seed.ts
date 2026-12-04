import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/crypto.js';

const prisma = new PrismaClient();

async function main() {
  const categories = [
    { slug: 'civic-gps', name: 'Civic & Geolocation', description: 'Real-world GPS and location-powered experiences.' },
    { slug: 'strategy', name: 'Strategy & Tactics', description: 'Turn-based and tactical titles.' },
    { slug: 'puzzle', name: 'Puzzle & Adventure', description: 'Mind-bending and exploratory adventures.' },
    { slug: 'arcade', name: 'Arcade & Action', description: 'High-energy arcade and action releases.' },
  ];

  for (const cat of categories) {
    await prisma.gameCategory.upsert({
      where: { slug: cat.slug },
      update: { name: cat.name, description: cat.description },
      create: cat,
    });
  }

  // Marketplace catalog starts with STREETPLAY (existing games.html titles remain on Games only)
  const streetplay = await prisma.game.upsert({
    where: { slug: 'streetplay' },
    update: {
      title: 'STREETPLAY',
      subtitle: 'Move. Capture. Belong.',
      shortDescription:
        'Turn your city into a real-world playground. Explore neighborhoods, capture GPS territories on foot, and outpace rival runner squads.',
      longDescription:
        'Turn your city into a real-world playground. Explore neighborhoods, capture GPS territories on foot, outpace rival runner squads, and forge health into unforgettable civic adventure.',
      isOriginal: true,
      isFeatured: true,
      isPopular: true,
      isPublished: true,
      availability: 'UPCOMING',
      pricePaise: 0,
      platforms: ['Android', 'iOS'],
      coverImageUrl: 'assets/streetplay_mockup.png',
      heroBannerUrl: 'assets/streetplay_mockup.png',
      externalStoreUrl: 'apps.html',
    },
    create: {
      slug: 'streetplay',
      title: 'STREETPLAY',
      subtitle: 'Move. Capture. Belong.',
      shortDescription:
        'Turn your city into a real-world playground. Explore neighborhoods, capture GPS territories on foot, and outpace rival runner squads.',
      longDescription:
        'Turn your city into a real-world playground. Explore neighborhoods, capture GPS territories on foot, outpace rival runner squads, and forge health into unforgettable civic adventure.',
      isOriginal: true,
      isFeatured: true,
      isPopular: true,
      isPublished: true,
      availability: 'UPCOMING',
      pricePaise: 0,
      platforms: ['Android', 'iOS'],
      coverImageUrl: 'assets/streetplay_mockup.png',
      heroBannerUrl: 'assets/streetplay_mockup.png',
      externalStoreUrl: 'apps.html',
    },
  });

  const civicCat = await prisma.gameCategory.findUnique({ where: { slug: 'civic-gps' } });
  if (civicCat) {
    await prisma.gameCategoryLink.upsert({
      where: { gameId_categoryId: { gameId: streetplay.id, categoryId: civicCat.id } },
      update: {},
      create: { gameId: streetplay.id, categoryId: civicCat.id },
    });
  }

  const screenshots = [
    { url: 'assets/streetplay_screen1.png', altText: 'STREETPLAY Onboarding', sortOrder: 1 },
    { url: 'assets/streetplay_screen2.png', altText: 'STREETPLAY Dashboard', sortOrder: 2 },
    { url: 'assets/streetplay_screen3.png', altText: 'STREETPLAY Capture Run', sortOrder: 3 },
    { url: 'assets/streetplay_screen4.png', altText: 'STREETPLAY Territory Wars', sortOrder: 4 },
  ];
  for (const img of screenshots) {
    const exists = await prisma.gameImage.findFirst({
      where: { gameId: streetplay.id, url: img.url },
    });
    if (!exists) {
      await prisma.gameImage.create({
        data: { gameId: streetplay.id, ...img, kind: 'SCREENSHOT' },
      });
    }
  }

  // Provision initial Super Admin only if explicitly supplied via environment variables
  const adminEmail = process.env.SEED_ADMIN_EMAIL?.toLowerCase().trim();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  if (adminEmail && adminPassword) {
    const passwordHash = await hashPassword(adminPassword);
    const adminUser = await prisma.user.upsert({
      where: { email: adminEmail },
      update: { passwordHash, emailVerified: true },
      create: {
        email: adminEmail,
        passwordHash,
        emailVerified: true,
        profile: { create: { displayName: 'Elyndor Admin' } },
        wishlist: { create: {} },
        cart: { create: {} },
      },
    });
    await prisma.adminRole.upsert({
      where: { userId: adminUser.id },
      update: { role: 'SUPER_ADMIN' },
      create: { userId: adminUser.id, role: 'SUPER_ADMIN', grantedBy: 'SEED_SCRIPT' },
    });
    console.info(`Seeded Super Admin: ${adminEmail}`);
  }

  console.info('Elyndor Marketplace seed complete (STREETPLAY).');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
