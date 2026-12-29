import unittest
from release_index import changes


def item(i, tag, **kwargs):
    return dict(
        id=i,
        tag_name=tag,
        published_at=f"2026-12-26T17:{i:02}:00Z",
        draft=False,
        prerelease=False,
        body="Original notes\n",
        **kwargs,
    )


class ReleaseIndex(unittest.TestCase):
    def setUp(self):
        self.rows = [
            item(14, "venaryo-v1.19.0"),
            item(44, "desktop-v0.1.9"),
            item(16, "android-v0.1.24"),
            item(45, "venaryo-desktop"),
            item(46, "venaryo-android"),
            item(47, "android-v0.1.25-rc.1"),
        ]
        for key in ("draft", "prerelease"):
            row = item(48, "android-v0.1.25")
            row[key] = True
            self.rows.append(row)

    def test_order_and_repeat(self):
        updates = list(changes(self.rows))
        self.assertEqual([r["id"] for r, _ in updates], [44, 16, 14])
        for row, body in updates:
            self.assertLess(body.index("desktop-v"), body.index("android-v"))
            self.assertLess(body.index("android-v"), body.index("venaryo-v"))
            self.assertTrue(body.endswith(row["body"]))
            row["body"] = body
        self.assertEqual(list(changes(self.rows)), [])

    def test_single_product(self):
        for row, body in list(changes(self.rows)):
            row["body"] = body
        self.rows.append(item(50, "android-v0.1.25"))
        updates = list(changes(self.rows))
        self.assertEqual(len(updates), 4)
        for row, body in updates:
            if row["id"] == 16:
                self.assertEqual(body, "Original notes\n")
            else:
                self.assertLess(body.index("android-v0.1.25"), body.index("desktop-v"))
                self.assertNotIn("0.1.24", body)

    def test_ordered_tags(self):
        android = "venaryo-android-v0.1.25"
        desktop = "venaryo-v1.19.0.20261226174900-desktop-v0.1.10"
        self.rows.extend([item(48, android), item(49, desktop)])
        updates = list(changes(self.rows))
        self.assertEqual([r["id"] for r, _ in updates], [49, 48, 14])
        for _, body in updates:
            self.assertIn("/tag/" + android, body)
            self.assertIn("/tag/" + desktop, body)
        self.rows.append(item(51, "venaryo-v1.19.0.20261226175100-android-v0.1.26"))
        self.assertEqual([r["id"] for r, _ in changes(self.rows)], [51, 49, 14])

    def test_grouped_tv_optional_and_stable_only(self):
        self.rows.extend([item(52,"venaryo-tv-v0.1.0"), item(53,"venaryo-tv-v0.1.1"), item(54,"venaryo-tv-v0.1.2-beta")])
        draft=item(55,"venaryo-tv-v0.1.2")
        draft["draft"]=True
        self.rows.append(draft)
        updates=list(changes(self.rows))
        self.assertEqual([r["id"] for r,_ in updates],[53,44,16,14])
        for row, body in updates:
            self.assertIn("[Venaryo TV]",body)
            self.assertIn("/tag/venaryo-tv-v0.1.1",body)
            self.assertNotIn("/tag/venaryo-tv-v0.1.2",body)
            row["body"]=body
        self.assertEqual(list(changes(self.rows)),[])

    def test_incomplete(self):
        with self.assertRaises(ValueError):
            list(changes(self.rows[:2]))


unittest.main()
