# دليل دورة الشغل الجديدة (Cloud-First Workflow)

الدليل ده بيشرح دورة الشغل اليومية من غير نسخ ملفات لوكال أو `.bat` أو Docker يومي.

---

## 1. الإعداد لمرة واحدة (One-time GitHub Secrets Setup)

ادخل على الريبو في GitHub:
**Settings → Secrets and variables → Actions → New repository secret**

وضيف الـ Secrets دي:

- `SUPABASE_ACCESS_TOKEN` — التوكن الشخصي من حساب Supabase (Account → Access Tokens)
- `SUPABASE_STAGING_PROJECT_REF` — الـ Project ID لمشروع الـ Staging
- `SUPABASE_STAGING_DB_PASSWORD` — باسورد الداتابيز لمشروع الـ Staging
- `SUPABASE_PROD_PROJECT_REF` — الـ Project ID لمشروع الـ Production
- `SUPABASE_PROD_DB_PASSWORD` — باسورد الداتابيز لمشروع الـ Production *(لو متساب فاضي بيستخدم `SUPABASE_DB_PASSWORD` الموجود)*

> **تأكيد Vercel:** اتأكد إن Environment Variables في **Vercel Preview** شاورة على مشروع **Supabase Staging**، وإن **Vercel Production** شاورة على **Supabase Production**.

---

## 2. الـ Cycle اليومي (4 خطوات)

1. **ابدأ Branch جديد من `master`:**
   ```powershell
   git switch master
   git pull
   git switch -c feat/my-feature
   ```
2. **احفظ وارفع التعديلات:**
   ```powershell
   git add -A
   git commit -m "وصف التعديل"
   git push -u origin feat/my-feature
   ```
3. **افتح Pull Request على GitHub:**
   - **GitHub Actions (`PR Quality Checks`)** هيشغّل أوتوماتيك: `typecheck` + `eslint` + `unit tests` + `build`.
   - **Vercel** هيطلعلك لينك **Preview** مستقل للبرانش ده تجربة لايف.
4. **عجبك؟ دوس Merge على `master`:**
   - **Vercel** هينشر النسخة على Production أوتوماتيك.
   - **GitHub Actions (`Supabase Migrations`)** هيطبّق أي migrations جديدة في الـ PR على Production أوتوماتيك.

---

## 3. الشغل على أكتر من حاجة في نفس الوقت (`git switch`)

من نفس المجلد (`D:\dental-lab-erp`) من غير أي كوبي ملفات:

1. احفظ شغلك الحالي في الـ branch بـ commit (حتى لو لسه مخلصتش):
   ```powershell
   git add -A
   git commit -m "wip: save current progress"
   ```
2. ارجع لـ `master` وافتح branch تاني للحاجة الجديدة:
   ```powershell
   git switch master
   git pull
   git switch -c fix/urgent-issue
   ```
3. خلّصت وعايز ترجع لشغلك الأولاني؟
   ```powershell
   git switch feat/my-feature
   ```

---

## 4. التعامل مع الـ Migrations بين Staging و Production

- **على Staging (للتجربة قبل الـ Merge):**
  1. ارفع الـ branch بتاعك (`git push`).
  2. في GitHub افتح تاب **Actions → Supabase Migrations → Run workflow**.
  3. اختار الـ branch بتاعك، وسيب `target_env` على `staging`، ودوس **Run workflow**.
- **على Production (وقت الـ Merge بس):**
  - أي migrations جوه branch لسه ما اتعملوش Merge على `master` **مش هتلمس Production**.
  - أول ما تعمل Merge للـ PR على `master`، الـ workflow بيشتغل أوتوماتيك بأمر `supabase db push --include-all` ويطبق migrations الـ PR ده بس حتى لو فيه feature تانية لسه مفتوحة.
