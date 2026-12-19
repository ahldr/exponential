(require 'org-roam)

(setq org-roam-directory (file-name-as-directory (getenv "ROAM_VAULT"))
      org-roam-db-location (getenv "ROAM_DB")
      org-id-locations-file (expand-file-name "org-id-locations" (getenv "HOME")))

(org-roam-db-sync t)

(let* ((expected (expand-file-name (getenv "ROAM_MOVED_FILE") org-roam-directory))
       (moved (org-roam-node-from-id "move-id"))
       (child (org-roam-node-from-id "child-id"))
       (links (org-roam-db-query [:select [source dest] :from links :where (= type "id")])))
  (unless (and moved child
               (equal (org-roam-node-file moved) expected)
               (equal (org-roam-node-file child) expected)
               (= 1 (length (org-roam-db-query
                             [:select [id] :from nodes :where (= id "move-id")])))
               (member '("ref-id" "move-id") links)
               (member '("move-id" "ref-id") links)
               (member '("child-id" "ref-id") links))
    (error "Org-roam index mismatch: moved=%S child=%S links=%S" moved child links)))
