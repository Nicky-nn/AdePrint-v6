package printer

type PrintJob struct {
	JobID        string `json:"job_id,omitempty"`
	PrinterAlias string `json:"printer_alias"`
	Format       string `json:"format,omitempty"` // auto | escpos_text | raw_base64 | image_base64 | pdf_base64 | url | pdf_url | image_url
	Payload      string `json:"payload,omitempty"`
	URL          string `json:"url,omitempty"`
	ExpiresAt    int64  `json:"expires_at,omitempty"`
	Copies       int    `json:"copies,omitempty"`
	Cut          *bool  `json:"cut,omitempty"`
	OpenDrawer   bool   `json:"open_drawer,omitempty"`
	Source       string `json:"source,omitempty"`
	ClientIP     string `json:"client_ip,omitempty"`
}

type JobReport struct {
	JobID        string `json:"job_id"`
	PrinterAlias string `json:"printer_alias"`
	Source       string `json:"source"`
	ClientIP     string `json:"client_ip,omitempty"`
	Channel      string `json:"channel"` // lan | local | cloud
	Status       string `json:"status"`
	Error        string `json:"error,omitempty"`
	PrintedAt    int64  `json:"printed_at"`
}

func BoolPtr(v bool) *bool {
	return &v
}

type PrintResult struct {
	JobID  string `json:"job_id"`
	Status string `json:"status"` // printed | already_printed | expired | error
	Error  string `json:"error,omitempty"`
}

type PrinterHealth struct {
	Alias      string `json:"alias"`
	DriverType string `json:"driver_type"`
	Status     string `json:"status"` // online | no_paper | cover_open | offline | error
	Detail     string `json:"detail,omitempty"`
}
