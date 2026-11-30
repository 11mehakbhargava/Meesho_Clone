import prisma from '../../config/prisma.js';
import bcrypt from 'bcryptjs';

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
    const { firebaseUid, email, phone, password } = req.body;

    if (!firebaseUid && !email && !phone) {
      return res.status(400).json({ success: false, error: "Missing Email, Phone, or Firebase Uid" });
    }

    const cleanEmail = email && typeof email === 'string' ? email.trim().toLowerCase() : null;
    const cleanPhone = phone && typeof phone === 'string' ? phone.trim().replace(/[^0-9]/g, '') : null;

    let profile = null;

    if (firebaseUid) {
      profile = await prisma.profile.findUnique({
        where: { id: firebaseUid }
      });
    }

    // Fallback: If not found by Firebase UID, lookup by email (case-insensitive)
    if (!profile && cleanEmail) {
      profile = await prisma.profile.findFirst({
        where: { email: { equals: cleanEmail, mode: 'insensitive' } }
      });
    }

    // Fallback: If still not found, lookup by phone
    if (!profile && cleanPhone) {
      profile = await prisma.profile.findFirst({
        where: { phone: cleanPhone }
      });
    }

    if (!profile) {
      return res.status(404).json({
        success: false,
        error: "Supplier profile not found in database. Please register as a supplier first or check your email."
      });
    }

    // Direct Database Password Verification (for Staff and Suppliers with passwordHash)
    if (password) {
      if (profile.passwordHash) {
        const isPasswordValid = await bcrypt.compare(password, profile.passwordHash);
        if (!isPasswordValid) {
          return res.status(401).json({
            success: false,
            error: "Invalid Email or Password. Please verify your credentials or contact your Store Owner."
          });
        }
      } else if (!firebaseUid) {
        // User has no passwordHash in DB and didn't provide Firebase Auth verification
        return res.status(400).json({
          success: false,
          needsFirebase: true,
          error: "Please authenticate using your registered Firebase account."
        });
      }
    }

    // If user was created with a temporary ID (like staff_...), link to firebaseUid if provided!
    if (profile && firebaseUid && profile.id !== firebaseUid && profile.id.startsWith('staff_')) {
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

    if (profile.isDeleted === true || profile.isActive === false) {
      return res.status(403).json({
        success: false,
        error: 'Account Suspended: Your supplier staff account has been deactivated by the Store Owner. Please contact your store administrator.',
        isSuspended: true,
      });
    }

    if (profile.role !== 'SUPPLIER' && profile.role !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Your role is not SUPPLIER'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Login Success',
      token: profile.id,
      user: profile
    });

  } catch (error) {
    console.error('loginSupplier error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};
