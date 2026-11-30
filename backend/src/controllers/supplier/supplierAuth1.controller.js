import prisma from '../../config/prisma.js';

// 1. REGISTER SUPPLIER (Firebase UID Based with Pre-Authorized Staff Linking)
export const registerSupplier = async (req, res) => {
  try {
    const { firebaseUid, email, fullName, storeName, phone } = req.body;

    if (!firebaseUid || !email) {
      return res.status(400).json({ error: "Missing Firebase Uid and Email" });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone ? phone.trim().replace(/[^0-9]/g, '') : null;

    // Check if user already exists by ID, email or phone
    let profile = await prisma.profile.findFirst({
      where: {
        OR: [
          { id: firebaseUid },
          { email: { equals: cleanEmail, mode: 'insensitive' } },
          ...(cleanPhone ? [{ phone: cleanPhone }] : [])
        ]
      }
    });

    if (profile) {
      // If user was pre-created as staff by Store Owner (id: staff_...), link to their new Firebase UID!
      if (profile.id !== firebaseUid) {
        await prisma.$executeRawUnsafe(`
          UPDATE profiles
          SET id = $1,
              full_name = COALESCE(full_name, $2),
              store_name = COALESCE(store_name, $3),
              phone = COALESCE(phone, $4),
              is_active = true,
              updated_at = NOW()
          WHERE id = $5
        `, firebaseUid, fullName || profile.fullName, storeName || profile.storeName, cleanPhone || profile.phone, profile.id);
        profile.id = firebaseUid;
      }

      return res.status(200).json({
        success: true,
        message: 'Pre-registered account linked successfully!',
        user: profile
      });
    }

    // Otherwise create brand new supplier profile
    profile = await prisma.profile.create({
      data: {
        id: firebaseUid,
        email: cleanEmail,
        fullName: fullName || "New Supplier",
        storeName: storeName || `${fullName || 'Supplier'}'s Store`,
        phone: cleanPhone,
        role: "SUPPLIER",
        tier: "Silver",
        tierLabel: "Silver Supplier",
        supplierRole: "OWNER",
        permissions: [
          "overview", "inventory", "add-product", "orders", "finance",
          "dropship", "returns", "reviews", "kyc", "analytics", "profile", "staff"
        ],
      }
    });

    return res.status(201).json({
      success: true,
      message: 'Supplier Registered Successfully',
      user: profile
    });

  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

// 2. LOGIN SUPPLIER (Firebase UID Based with Pre-Authorized Staff Fallback)
export const loginSupplier = async (req, res) => {
  try {
    const { firebaseUid, email, phone } = req.body;

    if (!firebaseUid && !email) {
      return res.status(400).json({ error: "Missing Firebase Uid and Email" });
    }

    let profile = null;

    if (firebaseUid) {
      profile = await prisma.profile.findUnique({
        where: { id: firebaseUid }
      });
    }

    // Fallback: If not found by Firebase UID, lookup by email (case-insensitive)
    if (!profile && email) {
      profile = await prisma.profile.findFirst({
        where: { email: { equals: email.trim(), mode: 'insensitive' } }
      });

      // If user was created with a temporary ID (like staff_...), link to firebaseUid!
      if (profile && firebaseUid && profile.id !== firebaseUid) {
        try {
          await prisma.$executeRawUnsafe(
            `UPDATE profiles SET id = $1, is_active = true, updated_at = NOW() WHERE id = $2`,
            firebaseUid,
            profile.id
          );
          profile.id = firebaseUid;
        } catch (linkErr) {
          console.warn('Failed to update profile PK to firebaseUid:', linkErr.message);
        }
      }
    }

    // Fallback: If still not found, lookup by phone
    if (!profile && phone) {
      const cleanPhone = phone.trim().replace(/[^0-9]/g, '');
      profile = await prisma.profile.findFirst({
        where: { phone: cleanPhone }
      });

      if (profile && firebaseUid && profile.id !== firebaseUid) {
        try {
          await prisma.$executeRawUnsafe(
            `UPDATE profiles SET id = $1, is_active = true, updated_at = NOW() WHERE id = $2`,
            firebaseUid,
            profile.id
          );
          profile.id = firebaseUid;
        } catch (linkErr) {
          console.warn('Failed to update profile PK to firebaseUid:', linkErr.message);
        }
      }
    }

    if (!profile) {
      return res.status(404).json({ error: "Supplier profile not found in database. Please register as a supplier first or check your email." });
    }

    if (profile.isDeleted === true || profile.isActive === false) {
      return res.status(403).json({
        error: 'Account Suspended: Your supplier staff account has been deactivated by the Store Owner. Please contact your store administrator.',
        isSuspended: true,
      });
    }

    if (profile.role !== 'SUPPLIER' && profile.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Access Denied: Your role is not SUPPLIER' });
    }

    return res.status(200).json({
      success: true,
      message: 'Login Success',
      user: profile
    });

  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};
